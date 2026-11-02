using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace AIRiskAssessment
{
    internal static class ScheduledLogUploader
    {
        private const string LogMutexName = @"Local\AIRiskAssessmentLogMutex";
        private const string UploaderMutexName = @"Local\AIRiskAssessmentUploaderMutex";
        private const string DefaultBackendUrl = "http://localhost:8000/api/logs/batch";
        private const int DefaultTimeoutSeconds = 15;

        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        private sealed class UploaderConfig
        {
            public string BackendUrl;
            public string ApiKey;
            public int TimeoutSeconds;

            public UploaderConfig()
            {
                BackendUrl = DefaultBackendUrl;
                ApiKey = "";
                TimeoutSeconds = DefaultTimeoutSeconds;
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool uploaderAcquired = false;
            using (Mutex uploaderMutex = new Mutex(false, UploaderMutexName))
            {
                try
                {
                    try
                    {
                        uploaderAcquired = uploaderMutex.WaitOne(0);
                    }
                    catch (AbandonedMutexException)
                    {
                        uploaderAcquired = true;
                    }

                    if (!uploaderAcquired)
                    {
                        // Another uploader instance is already running
                        return 0;
                    }

                    return RunSync(args);
                }
                catch (Exception ex)
                {
                    try
                    {
                        string dataDir = ResolveDataDir();
                        WriteStatus(dataDir, "error", "", 0, 0, ex.Message);
                    }
                    catch { }
                    return 1;
                }
                finally
                {
                    if (uploaderAcquired)
                    {
                        try { uploaderMutex.ReleaseMutex(); } catch { }
                    }
                }
            }
        }

        private static int RunSync(string[] args)
        {
            ConfigureTls();

            string dataDir = ResolveDataDir();
            string pendingPath = ResolvePendingLogPath(dataDir);
            string uploadingPath = Path.Combine(dataDir, "uploading_logs.jsonl");
            string configPath = Path.Combine(dataDir, "config.json");

            UploaderConfig config = LoadConfig(configPath, args);

            // 1. Atomically claim or merge pending_logs.jsonl into uploading_logs.jsonl
            ClaimPendingLogs(pendingPath, uploadingPath);

            // 2. Check if there is anything staged to upload
            if (!File.Exists(uploadingPath))
            {
                WriteStatus(dataDir, "idle", config.BackendUrl, 0, 0, "");
                return 0;
            }

            JavaScriptSerializer serializer = CreateSerializer();
            List<object> entries = ReadEntries(uploadingPath, serializer);

            if (entries.Count == 0)
            {
                SafeDelete(uploadingPath);
                WriteStatus(dataDir, "idle", config.BackendUrl, 0, 0, "");
                return 0;
            }

            // 3. Build batch JSON payload with machine + employee attribution
            Dictionary<string, object> batchPayload = new Dictionary<string, object>();
            batchPayload["hostname"] = Environment.MachineName;
            batchPayload["username"] = Environment.UserName;
            batchPayload["userDomain"] = Environment.UserDomainName;
            batchPayload["sentAt"] = DateTime.UtcNow.ToString("o");
            batchPayload["entryCount"] = entries.Count;
            batchPayload["entries"] = entries;

            string jsonBody = serializer.Serialize(batchPayload);

            // 4. POST batch to backend; delete uploading_logs.jsonl ONLY on HTTP 2xx
            int httpStatus = 0;
            string errorMessage = "";
            bool uploaded = PostBatch(config, jsonBody, out httpStatus, out errorMessage);

            if (uploaded)
            {
                SafeDelete(uploadingPath);
                WriteStatus(dataDir, "ok", config.BackendUrl, entries.Count, httpStatus, "");
                return 0;
            }

            // Keep uploading_logs.jsonl queued for the next 6am/6pm scheduled run
            WriteStatus(dataDir, "deferred", config.BackendUrl, entries.Count, httpStatus, errorMessage);
            return 1;
        }

        private static void ClaimPendingLogs(string pendingPath, string uploadingPath)
        {
            bool logLockAcquired = false;
            using (Mutex logMutex = new Mutex(false, LogMutexName))
            {
                try
                {
                    try
                    {
                        logLockAcquired = logMutex.WaitOne(TimeSpan.FromSeconds(10));
                    }
                    catch (AbandonedMutexException)
                    {
                        logLockAcquired = true;
                    }

                    if (!File.Exists(pendingPath))
                    {
                        return;
                    }

                    FileInfo pendingInfo = new FileInfo(pendingPath);
                    if (pendingInfo.Length == 0)
                    {
                        SafeDelete(pendingPath);
                        return;
                    }

                    string uploadingDir = Path.GetDirectoryName(uploadingPath);
                    if (!string.IsNullOrEmpty(uploadingDir) && !Directory.Exists(uploadingDir))
                    {
                        Directory.CreateDirectory(uploadingDir);
                    }

                    if (!File.Exists(uploadingPath))
                    {
                        File.Move(pendingPath, uploadingPath);
                    }
                    else
                    {
                        // Previous upload was deferred; append newer pending logs onto uploading_logs.jsonl
                        byte[] newBytes = File.ReadAllBytes(pendingPath);
                        if (newBytes.Length > 0)
                        {
                            AppendBytesWithNewlineBoundary(uploadingPath, newBytes);
                        }
                        File.Delete(pendingPath);
                    }
                }
                finally
                {
                    if (logLockAcquired)
                    {
                        try { logMutex.ReleaseMutex(); } catch { }
                    }
                }
            }
        }

        private static void AppendBytesWithNewlineBoundary(string targetPath, byte[] bytesToAppend)
        {
            using (FileStream fs = new FileStream(targetPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read))
            {
                if (fs.Length > 0)
                {
                    fs.Seek(-1, SeekOrigin.End);
                    int lastByte = fs.ReadByte();
                    if (lastByte != '\n')
                    {
                        fs.WriteByte((byte)'\n');
                    }
                }
                else
                {
                    fs.Seek(0, SeekOrigin.End);
                }

                fs.Write(bytesToAppend, 0, bytesToAppend.Length);
                if (bytesToAppend[bytesToAppend.Length - 1] != (byte)'\n')
                {
                    fs.WriteByte((byte)'\n');
                }
                fs.Flush();
            }
        }

        private static List<object> ReadEntries(string uploadingPath, JavaScriptSerializer serializer)
        {
            List<object> entries = new List<object>();
            string[] lines = File.ReadAllLines(uploadingPath, Utf8NoBom);

            for (int i = 0; i < lines.Length; i++)
            {
                string trimmed = lines[i].Trim();
                if (trimmed.Length == 0)
                {
                    continue;
                }

                try
                {
                    object parsed = serializer.DeserializeObject(trimmed);
                    if (parsed != null)
                    {
                        entries.Add(parsed);
                    }
                }
                catch
                {
                    // Skip malformed partial lines so one bad line cannot block the entire batch forever
                }
            }

            return entries;
        }

        private static bool PostBatch(UploaderConfig config, string jsonBody, out int httpStatus, out string errorMessage)
        {
            httpStatus = 0;
            errorMessage = "";

            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(config.BackendUrl);
                request.Method = "POST";
                request.ContentType = "application/json; charset=utf-8";
                request.Accept = "application/json";
                request.UserAgent = "AIRiskAssessment-Uploader/1.0";
                request.Timeout = config.TimeoutSeconds * 1000;
                request.ReadWriteTimeout = config.TimeoutSeconds * 1000;
                request.KeepAlive = false;

                if (!string.IsNullOrWhiteSpace(config.ApiKey))
                {
                    request.Headers["Authorization"] = "Bearer " + config.ApiKey.Trim();
                }

                byte[] bodyBytes = Utf8NoBom.GetBytes(jsonBody);
                request.ContentLength = bodyBytes.Length;

                using (Stream reqStream = request.GetRequestStream())
                {
                    reqStream.Write(bodyBytes, 0, bodyBytes.Length);
                    reqStream.Flush();
                }

                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    httpStatus = (int)response.StatusCode;
                    return httpStatus >= 200 && httpStatus < 300;
                }
            }
            catch (WebException webEx)
            {
                HttpWebResponse errResp = webEx.Response as HttpWebResponse;
                if (errResp != null)
                {
                    httpStatus = (int)errResp.StatusCode;
                    errResp.Close();
                }
                errorMessage = webEx.Message;
                return false;
            }
            catch (Exception ex)
            {
                errorMessage = ex.Message;
                return false;
            }
        }

        private static UploaderConfig LoadConfig(string configPath, string[] args)
        {
            UploaderConfig config = new UploaderConfig();

            if (File.Exists(configPath))
            {
                try
                {
                    string rawJson = File.ReadAllText(configPath, Utf8NoBom);
                    JavaScriptSerializer serializer = CreateSerializer();
                    Dictionary<string, object> dict = serializer.DeserializeObject(rawJson) as Dictionary<string, object>;
                    if (dict != null)
                    {
                        if (dict.ContainsKey("backendUrl") && dict["backendUrl"] != null)
                        {
                            string url = Convert.ToString(dict["backendUrl"]).Trim();
                            if (url.Length > 0)
                            {
                                config.BackendUrl = url;
                            }
                        }

                        if (dict.ContainsKey("apiKey") && dict["apiKey"] != null)
                        {
                            config.ApiKey = Convert.ToString(dict["apiKey"]).Trim();
                        }

                        if (dict.ContainsKey("timeoutSeconds") && dict["timeoutSeconds"] != null)
                        {
                            int parsedTimeout = Convert.ToInt32(dict["timeoutSeconds"]);
                            if (parsedTimeout > 0 && parsedTimeout <= 300)
                            {
                                config.TimeoutSeconds = parsedTimeout;
                            }
                        }
                    }
                }
                catch { }
            }

            string envUrl = Environment.GetEnvironmentVariable("AIRISK_BACKEND_URL");
            if (!string.IsNullOrWhiteSpace(envUrl))
            {
                config.BackendUrl = envUrl.Trim();
            }

            if (args != null)
            {
                for (int i = 0; i < args.Length - 1; i++)
                {
                    if (string.Equals(args[i], "--url", StringComparison.OrdinalIgnoreCase))
                    {
                        string argUrl = args[i + 1].Trim();
                        if (argUrl.Length > 0)
                        {
                            config.BackendUrl = argUrl;
                        }
                    }
                }
            }

            return config;
        }

        private static void WriteStatus(
            string dataDir,
            string status,
            string backendUrl,
            int entryCount,
            int httpStatus,
            string errorMessage)
        {
            try
            {
                if (!Directory.Exists(dataDir))
                {
                    Directory.CreateDirectory(dataDir);
                }

                Dictionary<string, object> statusObj = new Dictionary<string, object>();
                statusObj["lastAttemptAt"] = DateTime.UtcNow.ToString("o");
                statusObj["status"] = status;
                if (!string.IsNullOrEmpty(backendUrl))
                {
                    statusObj["backendUrl"] = backendUrl;
                }
                statusObj["entryCount"] = entryCount;
                if (httpStatus > 0)
                {
                    statusObj["httpStatus"] = httpStatus;
                }
                if (!string.IsNullOrEmpty(errorMessage))
                {
                    statusObj["error"] = errorMessage;
                }

                JavaScriptSerializer serializer = CreateSerializer();
                string json = serializer.Serialize(statusObj);
                string statusPath = Path.Combine(dataDir, "last_sync_status.json");
                File.WriteAllText(statusPath, json + "\n", Utf8NoBom);
            }
            catch { }
        }

        private static string ResolveDataDir()
        {
            string overrideDir = Environment.GetEnvironmentVariable("AIRISK_DATA_DIR");
            if (!string.IsNullOrWhiteSpace(overrideDir))
            {
                return overrideDir.Trim();
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "AIRiskAssessment");
        }

        private static string ResolvePendingLogPath(string dataDir)
        {
            string overridePath = Environment.GetEnvironmentVariable("AIRISK_LOG_PATH");
            if (!string.IsNullOrWhiteSpace(overridePath))
            {
                return overridePath.Trim();
            }

            return Path.Combine(dataDir, "pending_logs.jsonl");
        }

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = int.MaxValue;
            return serializer;
        }

        private static void ConfigureTls()
        {
            try
            {
                // Enable TLS 1.2 (3072)
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
            }
            catch { }

            try
            {
                // Enable TLS 1.3 (12288) on supported Windows builds
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)12288;
            }
            catch { }
        }

        private static void SafeDelete(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
            }
            catch { }
        }
    }
}

