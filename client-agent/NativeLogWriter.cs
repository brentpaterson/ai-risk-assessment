using System;
using System.IO;
using System.Text;
using System.Threading;

namespace AIRiskAssessment
{
    internal static class NativeLogWriter
    {
        private const int MaxMessageBytes = 32 * 1024 * 1024; // 32 MB safety cap
        private const string MutexName = @"Local\AIRiskAssessmentLogMutex";
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        private static int Main()
        {
            try
            {
                string logFilePath = ResolveLogFilePath();
                using (Stream stdin = Console.OpenStandardInput())
                using (Stream stdout = Console.OpenStandardOutput())
                {
                    while (true)
                    {
                        byte[] lengthBytes = ReadExact(stdin, 4);
                        if (lengthBytes == null)
                        {
                            // Clean EOF from Chrome after sendNativeMessage completes
                            break;
                        }

                        int messageLength = BitConverter.ToInt32(lengthBytes, 0);
                        if (messageLength <= 0 || messageLength > MaxMessageBytes)
                        {
                            WriteResponse(stdout, "{\"ok\":false,\"error\":\"invalid_length\"}");
                            return 1;
                        }

                        byte[] payloadBytes = ReadExact(stdin, messageLength);
                        if (payloadBytes == null)
                        {
                            WriteResponse(stdout, "{\"ok\":false,\"error\":\"unexpected_eof\"}");
                            return 1;
                        }

                        string jsonLine = Utf8NoBom.GetString(payloadBytes).Trim();
                        if (jsonLine.Length > 0)
                        {
                            // Collapse any stray raw line breaks so each entry stays strictly 1 line in JSONL
                            jsonLine = jsonLine.Replace("\r", "").Replace("\n", "");
                            AppendLineThreadSafe(logFilePath, jsonLine);
                        }

                        WriteResponse(stdout, "{\"ok\":true}");
                    }
                }

                return 0;
            }
            catch
            {
                return 1;
            }
        }

        private static string ResolveLogFilePath()
        {
            string overridePath = Environment.GetEnvironmentVariable("AIRISK_LOG_PATH");
            if (!string.IsNullOrWhiteSpace(overridePath))
            {
                return overridePath;
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(localAppData, "AIRiskAssessment", "pending_logs.jsonl");
        }

        private static void AppendLineThreadSafe(string filePath, string jsonLine)
        {
            bool acquired = false;
            using (Mutex mutex = new Mutex(false, MutexName))
            {
                try
                {
                    try
                    {
                        acquired = mutex.WaitOne(TimeSpan.FromSeconds(5));
                    }
                    catch (AbandonedMutexException)
                    {
                        acquired = true;
                    }

                    string directory = Path.GetDirectoryName(filePath);
                    if (!string.IsNullOrEmpty(directory) && !Directory.Exists(directory))
                    {
                        Directory.CreateDirectory(directory);
                    }

                    byte[] lineBytes = Utf8NoBom.GetBytes(jsonLine + "\n");
                    using (FileStream fs = new FileStream(filePath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                    {
                        fs.Write(lineBytes, 0, lineBytes.Length);
                        fs.Flush();
                    }
                }
                finally
                {
                    if (acquired)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                }
            }
        }

        private static byte[] ReadExact(Stream stream, int count)
        {
            byte[] buffer = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int read = stream.Read(buffer, offset, count - offset);
                if (read <= 0)
                {
                    return null;
                }
                offset += read;
            }
            return buffer;
        }

        private static void WriteResponse(Stream stdout, string json)
        {
            byte[] bytes = Utf8NoBom.GetBytes(json);
            byte[] lengthPrefix = BitConverter.GetBytes(bytes.Length);
            stdout.Write(lengthPrefix, 0, 4);
            stdout.Write(bytes, 0, bytes.Length);
            stdout.Flush();
        }
    }
}
