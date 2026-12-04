export const routes = {
  setup: "./pages/setup.html",
  login: "./pages/login.html",
  home: "./pages/home.html",
  "hall-control": "./pages/cinema.html",
  "hall-playlists": "./pages/playlist-editor.html",
  "hall-cpl": "./pages/hall-cpl.html",
  "hall-kdm": "./pages/hall-kdm.html",
  "hall-log": "./pages/hall-log.html",
  content: "./pages/content.html",
  kdm: "./pages/kdm.html",
  dcp: "./pages/dcp.html",
  "film-playback": "./pages/film-playback.html",
  "film-schedule": "./pages/film-schedule.html",
  settings: "./pages/settings.html",
  "settings-complex": "./pages/settings-complex.html",
  "settings-storage": "./pages/settings-storage.html",
  "settings-halls": "./pages/settings-halls.html",
  "settings-ticketing": "./pages/settings-ticketing.html",
  "settings-notifications": "./pages/settings-notifications.html",
  user: "./pages/user.html",
  about: "./pages/about.html",
};

export const pageTitles = {
  login: "Log in",
  setup: "Setup Wizard",
  home: "Home",
  "hall-control": "Hall Control",
  "hall-playlists": "Playlist Editor",
  "hall-cpl": "CPL Management",
  "hall-kdm": "KDM Management",
  "hall-log": "Server Logs",
  content: "Content",
  kdm: "KDM Management",
  dcp: "DCP Management",
  "film-playback": "Film Show Templates",
  "film-schedule": "Film Schedule",
  settings: "Other Settings",
  "settings-complex": "Complex Setup",
  "settings-storage": "Repository & FTP",
  "settings-halls": "Hall Connections",
  "settings-ticketing": "Ticketing Connection",
  "settings-notifications": "External Notifications",
  user: "User Management",
  about: "About",
};

export const appState = {
  setupStatusCache: null,
  setupDraftCache: null,
  authStatusCache: null,
  cinemaShowsCache: new Map(),
  runtimeHallsCache: null,
};

export function clearSetupStatusCache() {
  appState.setupStatusCache = null;
  appState.setupDraftCache = null;
}

export function clearRuntimeHallsCache() {
  appState.runtimeHallsCache = null;
}

export function clearAuthenticatedUser() {
  appState.authStatusCache = Promise.resolve({ authenticated: false });
}

export function setAuthenticatedUser(user) {
  appState.authStatusCache = Promise.resolve({
    authenticated: true,
    user,
  });
}
