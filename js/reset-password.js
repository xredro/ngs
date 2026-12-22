/* =========================
FILE OVERVIEW
========================= */
// Password reset functionality with Appwrite

/* =========================
EXTERNAL SERVICE SETUP
========================= */
const client = new Appwrite.Client()
  .setEndpoint(window.XR_CFG.endpoint)
  .setProject(window.XR_CFG.projectId);

const account = new Appwrite.Account(client);
const databases = new Appwrite.Databases(client);

/* =========================
CORE BUSINESS LOGIC
========================= */
async function confirmReset() {
  const params = new URLSearchParams(location.search);
  const userId = params.get("userId");
  const secret = params.get("secret");
  const password = document.getElementById("newPassword").value;

  if (!password || password.length < 8) {
    showToast("Password must be at least 8 characters", "warning");
    return;
  }

  await account.updateRecovery(userId, secret, password, password);
  showToast("Password updated. Please log in.", "success");
  window.location.href = "login.html";
}
