/**
 * AI Risk Assessment - Interceptor Main Entry Point (Main World)
 * Initializes file, fetch, and WebSocket interceptors in the web page execution context at document_start.
 */

(function initMainWorldInterceptors() {
  if (window.__AI_RISK_INTERCEPTOR_INSTALLED__) return;
  window.__AI_RISK_INTERCEPTOR_INSTALLED__ = true;

  // Shared state between file, fetch, and WebSocket interceptors in the Main World
  const interceptorState = {
    activeNetworkPrompt: "",
    activeNetworkModel: "",
    activeConversationId: "",
    loggingEnabled: false,
    complexLoggingEnabled: false,

    logComplex(tag, ...args) {
      if (this.loggingEnabled && this.complexLoggingEnabled) {
        console.log(`%c[Diagnostic ${tag}]`, "color: #8b5cf6; font-weight: bold;", ...args);
      }
    }
  };

  // 1. Install File Upload Hook
  if (typeof AIRiskFileInterceptor !== "undefined") {
    AIRiskFileInterceptor.install(interceptorState);
  }

  // 2. Install Fetch Hook
  if (typeof AIRiskFetchInterceptor !== "undefined") {
    AIRiskFetchInterceptor.install(interceptorState);
  }

  // 3. Install WebSocket Hook
  if (typeof AIRiskWebSocketInterceptor !== "undefined") {
    AIRiskWebSocketInterceptor.install(interceptorState);
  }

  // Listen for logging state from the isolated content script
  window.addEventListener("message", (event) => {
    if (event.source === window && event.data?.type === "AI_RISK_LOGGING_STATE") {
      interceptorState.loggingEnabled = event.data.enabled === true;
      interceptorState.complexLoggingEnabled = event.data.complexEnabled === true;
      if (interceptorState.loggingEnabled) {
        console.log(
          "%c[AI Risk Assessment] 🌐 Network & Worker Interceptor active in Main World",
          "color: #059669; font-weight: bold;"
        );
      }
    }
  });
})();
