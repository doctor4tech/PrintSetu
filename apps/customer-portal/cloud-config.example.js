// Copy this file to cloud-config.js (gitignored or deployed with your public anon key ONLY).
// NEVER put your Supabase service_role key in any browser file!
//
// Once cloud-config.js is deployed next to index.html, customers scanning a shop QR code like:
//   https://doctor4tech.github.io/PrintSetu/?c=SHAR1234
// can upload documents straight from their own 4G/5G mobile internet to the shop's private queue.
window.PRINTSETU_CLOUD_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: "",
};
