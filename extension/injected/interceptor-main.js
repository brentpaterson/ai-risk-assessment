/**
 * AI Risk Assessment - Interceptor Main Entry Point (Main World)
 * Initializes fetch and WebSocket interceptors in the web page execution context at document_start.
 */

(function initMainWorldInterceptors() {
  if (window.__AI_RISK_INTERCEPTOR_INSTALLED__) return;
  window.__AI_RISK_INTERCEPTOR_INSTALLED__ = true;

  // Shared state between fetch and WebSocket interceptors in the Main World
  const interceptorState = {
    activeNetworkPrompt: ""
  };

  // 1. Install Fetch Hook
  if (typeof AIRiskFetchInterceptor !== "undefined") {
    AIRiskFetchInterceptor.install(interceptorState);
  }

  // 2. Install WebSocket Hook
  if (typeof AIRiskWebSocketInterceptor !== "undefined") {
    AIRiskWebSocketInterceptor.install(interceptorState);
  }

  // Listen for logging state from the isolated content script
  window.addEventListener("message", (event) => {
    if (event.source === window && event.data?.type === "AI_RISK_LOGGING_STATE") {
      if (event.data.enabled === true) {
        console.log("%c[AI Risk Assessment] 🌐 Network & Worker Interceptor active in Main World", "color: #059669; font-weight: bold;");
      }
    }
  });
})();

