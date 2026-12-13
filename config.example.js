// === ADAPTIQ RUNTIME CONFIG ===
// Browser configuration.
//
// claudeApiKey is used by legacy browser features such as question generation.
// Leave it empty on shared deployments. In-session coaching uses the Flask
// endpoint and its server-side ANTHROPIC_API_KEY.
window.ADAPTIQ_CONFIG = {
  apiBaseUrl: "http://localhost:5000",
  clerkPublishableKey: "", // Browser-safe Clerk publishable key (pk_...).
  apiBaseUrl: "", // Optional deployed Flask API origin; defaults to localhost:5000.
  claudeApiKey: "",
  // Enable after the team approves the reflection wording.
  showReviewedReflectionMessages: false,
};

window.AdaptIQPaceConfig = {
  pauseThresholdMs: 3000,
};
