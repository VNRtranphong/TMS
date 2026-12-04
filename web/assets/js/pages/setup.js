import { apiPost } from "../api.js";
import { updateUserDisplay } from "../layout.js";
import { appState, clearSetupStatusCache, setAuthenticatedUser } from "../state.js";

const setupState = {
  step: 0,
  tests: [false, false, false],
  account: null,
  databaseExisted: false,
  existingTmsDatabase: null,
  adoptedExistingDatabase: false,
};

export function initSetupWizard() {
  resetSetupState();

  document.querySelectorAll("[data-test-step]").forEach((button) => {
    button.addEventListener("click", () => testSetupStep(Number(button.dataset.testStep)));
  });

  ["mysqlHost", "mysqlPort", "mysqlDatabase", "mysqlUser", "mysqlPassword"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => resetDatabaseStep());
  });

  ["accountUsername", "accountPassword", "accountPasswordConfirm"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => resetSetupTest(1));
  });

  ["existingAdminUsername", "existingAdminPassword"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", () => {
      setupState.adoptedExistingDatabase = false;
      setupState.tests[0] = false;
      setupState.tests[1] = false;
      setAdoptResult("", "Once verified, this TMS database will be used as is.");
      updateSetupNextState();
    });
  });

  document.getElementById("adoptDatabaseButton")?.addEventListener("click", () => {
    void adoptExistingDatabase();
  });

  document.getElementById("setupBack").addEventListener("click", () => {
    if (setupState.step > 0) {
      setupState.step -= 1;
      renderSetupStep();
      void saveCurrentDraft();
    }
  });

  document.getElementById("setupNext").addEventListener("click", () => {
    if (setupState.step < 2) {
      setupState.step += setupState.adoptedExistingDatabase && setupState.step === 0 ? 2 : 1;
      renderSetupStep();
      void saveCurrentDraft();
      return;
    }

    void completeSetup();
  });

  applySetupDraft(appState.setupDraftCache);
  renderSetupStep();
  renderExistingTmsPanel();
}

function resetSetupState() {
  setupState.step = 0;
  setupState.tests = [false, false, false];
  setupState.account = null;
  setupState.databaseExisted = false;
  setupState.existingTmsDatabase = null;
  setupState.adoptedExistingDatabase = false;
}

function applySetupDraft(draft) {
  if (!draft) {
    return;
  }

  if (draft.database) {
    setInputValue("mysqlHost", draft.database.host);
    setInputValue("mysqlPort", draft.database.port);
    setInputValue("mysqlDatabase", draft.database.database);
    setInputValue("mysqlUser", draft.database.user);
  }

  if (draft.account) {
    setInputValue("accountUsername", draft.account.username);
    setupState.account = draft.account;
  }

  setupState.step = Number.isInteger(draft.step) ? Math.max(0, Math.min(2, draft.step)) : 0;
  setupState.tests = Array.isArray(draft.tests) ? [
    Boolean(draft.tests[0]),
    Boolean(draft.tests[1]),
    Boolean(draft.tests[2]),
  ] : setupState.tests;
  setupState.databaseExisted = Boolean(draft.databaseExisted);
}

function renderSetupStep() {
  document.querySelectorAll("[data-setup-step]").forEach((section) => {
    section.classList.toggle("hidden", Number(section.dataset.setupStep) !== setupState.step);
  });

  document.querySelectorAll("[data-setup-step-indicator]").forEach((step) => {
    const index = Number(step.dataset.setupStepIndicator);
    step.classList.toggle("step-primary", index <= setupState.step);
  });

  const back = document.getElementById("setupBack");
  const next = document.getElementById("setupNext");

  back.disabled = setupState.step === 0;
  next.innerHTML = setupState.step === 2
    ? 'Enter system <i class="fas fa-check"></i>'
    : 'Next <i class="fas fa-angle-right"></i>';

  updateSetupNextState();
}

function updateSetupNextState() {
  const next = document.getElementById("setupNext");
  if (!next) return;

  if (setupState.step === 0) {
    next.disabled = !setupState.tests[0];
  } else if (setupState.step === 1) {
    next.disabled = !setupState.tests[1];
  } else {
    next.disabled = !(setupState.adoptedExistingDatabase || (setupState.tests[0] && setupState.tests[1]));
  }
}

async function testSetupStep(step) {
  const button = document.querySelector(`[data-test-step="${step}"]`);
  button.disabled = true;
  button.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Processing';
  setTestResult(step, "", step === 0 ? "Checking database..." : "Saving administrator account...");

  try {
    if (step === 0) {
      const result = await apiPost("/api/setup/database/test", readDatabaseForm());
      setupState.databaseExisted = Boolean(result.databaseExisted);
      setupState.existingTmsDatabase = result.status === "tms-existing" ? result : null;
      setupState.tests[0] = result.status !== "tms-existing";
      renderExistingTmsPanel();
      setTestResult(0, result.status === "tms-existing" ? "" : "success", getDatabaseStatusMessage(result));
    } else if (step === 1) {
      const account = readAccountForm();
      const result = await apiPost("/api/setup/account", account);
      setupState.account = { username: account.username };
      setupState.tests[1] = true;
      setAuthenticatedUser(result.user);
      updateUserDisplay(result.user?.username);
      setTestResult(1, "success", "Administrator account created; you can continue.");
    }

    button.innerHTML = getSetupTestButtonLabel(step, true);
    updateSetupNextState();
    void saveCurrentDraft();
  } catch (error) {
    setupState.tests[step] = false;
    setTestResult(step, "error", error instanceof Error ? error.message : "Operation failed.");
    button.innerHTML = getSetupTestButtonLabel(step, false);
    updateSetupNextState();
  } finally {
    button.disabled = false;
  }
}

async function adoptExistingDatabase() {
  const button = document.getElementById("adoptDatabaseButton");
  button.disabled = true;
  button.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Verifying';
  setAdoptResult("", "Verifying existing administrator account...");

  try {
    const result = await apiPost("/api/setup/database/adopt", {
      ...readDatabaseForm(),
      adminUsername: document.getElementById("existingAdminUsername").value.trim(),
      adminPassword: document.getElementById("existingAdminPassword").value,
    });
    setupState.tests[0] = true;
    setupState.tests[1] = true;
    setupState.adoptedExistingDatabase = true;
    setAuthenticatedUser(result.user);
    updateUserDisplay(result.user?.username);
    setTestResult(0, "success", "Existing TMS database verified; you can continue.");
    setAdoptResult("success", "Verified; the system will keep using this database.");
    updateSetupNextState();
  } catch (error) {
    setupState.tests[0] = false;
    setupState.tests[1] = false;
    setupState.adoptedExistingDatabase = false;
    setAdoptResult("error", error instanceof Error ? error.message : "Verification failed.");
    updateSetupNextState();
  } finally {
    button.disabled = false;
    button.innerHTML = '<i class="fas fa-key"></i> Verify and use this database';
  }
}

function getSetupTestButtonLabel(step, retest) {
  if (step === 0) {
    return retest
      ? '<i class="fas fa-plug"></i> Check database again'
      : '<i class="fas fa-plug"></i> Check and initialize database';
  }

  return retest
    ? '<i class="fas fa-floppy-disk"></i> Save administrator account again'
    : '<i class="fas fa-floppy-disk"></i> Save administrator account';
}

function getDatabaseStatusMessage(result) {
  if (result.status === "tms-existing") {
    return "Existing TMS database detected. Verify an administrator account from it to continue.";
  }
  if (result.status === "missing") {
    return "Database did not exist; it was created and initialized as a TMS database.";
  }
  if (result.status === "empty") {
    return "Empty database initialized as a TMS database.";
  }
  return "Database connection test passed.";
}

async function saveCurrentDraft() {
  if (!setupState.tests[0] || setupState.adoptedExistingDatabase) {
    return;
  }

  await apiPost("/api/setup/draft", {
    step: setupState.step,
    tests: setupState.tests,
    databaseExisted: setupState.databaseExisted,
    account: setupState.account,
  }).catch(() => undefined);
}

async function completeSetup() {
  const next = document.getElementById("setupNext");
  next.disabled = true;

  try {
    await apiPost("/api/setup/complete", {});
    clearSetupStatusCache();
    document.body.classList.remove("setup-mode");
    window.location.replace("#/home");
  } catch (error) {
    next.disabled = false;
    setTestResult(2, "error", error instanceof Error ? error.message : "Failed to save setup status.");
  }
}

function resetDatabaseStep() {
  setupState.tests[0] = false;
  setupState.tests[1] = false;
  setupState.account = null;
  setupState.existingTmsDatabase = null;
  setupState.adoptedExistingDatabase = false;
  setTestResult(0, "", "Settings changed; check the database again before continuing.");
  renderExistingTmsPanel();
  updateSetupNextState();
}

function resetSetupTest(step) {
  if (!setupState.tests[step]) {
    return;
  }

  setupState.tests[step] = false;
  if (step === 1) {
    setupState.account = null;
  }
  setTestResult(step, "", "Settings changed; save again before continuing.");
  updateSetupNextState();
}

function setTestResult(step, type, message) {
  const result = document.querySelector(`[data-test-result="${step}"]`);
  if (!result) {
    return;
  }
  setResultNode(result, type, message);
}

function setAdoptResult(type, message) {
  const result = document.getElementById("adoptDatabaseResult");
  if (result) {
    setResultNode(result, type, message);
  }
}

function setResultNode(result, type, message) {
  result.classList.remove("success", "error");
  if (type) {
    result.classList.add(type);
  }
  const icon = type === "success" ? "fa-check-circle" : type === "error" ? "fa-circle-xmark" : "fa-circle-info";
  result.innerHTML = `<i class="fas ${icon}"></i>${escapeHtml(message)}`;
}

function renderExistingTmsPanel() {
  const panel = document.getElementById("existingTmsPanel");
  const summary = document.getElementById("existingTmsSummary");
  if (!panel || !summary) {
    return;
  }

  const result = setupState.existingTmsDatabase;
  panel.classList.toggle("hidden", !result);
  if (!result) {
    summary.innerHTML = "";
    return;
  }

  const info = result.summary || {};
  summary.innerHTML = [
    ["Existing users", String(info.userCount ?? 0)],
    ["Setup status", info.completed ? "Completed" : "Incomplete"],
    ["Setting", Array.isArray(info.configKeys) && info.configKeys.length ? info.configKeys.join(",") : "-"],
    ["Identity", info.identity?.app || "Legacy TMS schema"],
  ].map(([label, value]) => `
    <div>
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
    </div>
  `).join("");
}

function readDatabaseForm() {
  return {
    host: document.getElementById("mysqlHost").value.trim(),
    port: Number(document.getElementById("mysqlPort").value),
    database: document.getElementById("mysqlDatabase").value.trim(),
    user: document.getElementById("mysqlUser").value.trim(),
    password: document.getElementById("mysqlPassword").value,
  };
}

function readAccountForm() {
  const username = document.getElementById("accountUsername").value.trim();
  const password = document.getElementById("accountPassword").value;
  const confirmPassword = document.getElementById("accountPasswordConfirm").value;

  if (!username) {
    throw new Error("Enter the administrator username.");
  }
  if (password.length < 4) {
    throw new Error("Password must be at least 4 characters.");
  }
  if (password !== confirmPassword) {
    throw new Error("The passwords do not match.");
  }
  return { username, password };
}

function setInputValue(id, value) {
  const input = document.getElementById(id);
  if (input && value !== undefined && value !== null) {
    input.value = value;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
