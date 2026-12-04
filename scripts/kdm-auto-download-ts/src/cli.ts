#!/usr/bin/env node
import { Command } from "commander";
import {
  clearCachedPasscode,
  clearCookies,
  compactItem,
  doBrowserLogin,
  downloadKdm,
  downloadMany,
  getCurrentUser,
  getDownloadLink,
  getHeadformOptions,
  getSession,
  listKdm,
  printJson,
  searchKdm
} from "./api.js";
import { COOKIE_FILE } from "./config.js";

function addCommonFilters(command: Command): Command {
  return command
    .option("--pid <pid>", "Project ID, e.g. HX202606043")
    .option("--downloaded <downloaded>", "0=not downloaded, 1/2=Downloaded", parseNumber)
    .option("--category <category>", "1=China Film titles, 2=Huaxia titles", parseNumber)
    .option("--term <term>", "1=general release, 2=events, 3=Extended", parseNumber);
}

function parseNumber(value: string): number {
  return Number.parseInt(value, 10);
}

function argvValue(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    return process.argv[index + 1];
  }
  const prefix = `--${name}=`;
  return process.argv.find((item) => item.startsWith(prefix))?.slice(prefix.length);
}

function loginPositionalValue(position: 0 | 1): string | undefined {
  const commandIndex = process.argv.indexOf("login");
  if (commandIndex < 0) return undefined;
  const values = process.argv
    .slice(commandIndex + 1)
    .filter((item) => !item.startsWith("--"));
  return values[position];
}

function collectGlobals(command: Command): any {
  return command.optsWithGlobals();
}

async function withSession(command: Command): Promise<any> {
  const options = collectGlobals(command);
  return getSession({
    autoLogin: options.autoLogin,
    username: options.username,
    password: options.password,
    quiet: options.json
  });
}

function success(command: Command, result: any): void {
  const options = collectGlobals(command);
  if (options.json) printJson({ success: true, result });
  else printTable(command.name(), result);
}

function printTable(commandName: string, result: any): void {
  if (commandName === "user") {
    console.log(`${result.account} / ${result.name}`);
  } else if (commandName === "films") {
    console.log(`Films: ${result.total}`);
    for (const item of result.data.slice(0, 100)) {
      console.log(`${item.value}\t${item.label}\t${item.last_publish_time || ""}`);
    }
  } else if (commandName === "list" || commandName === "search") {
    const rows = result.data || [];
    const pageinfo = result.pageinfo || {};
    if (Object.keys(pageinfo).length) console.log(`Page ${pageinfo.page || 1} / ${pageinfo.total || rows.length} `);
    else console.log(`Total ${result.total ?? rows.length} `);
    for (const item of rows) {
      const mainPid = item.main_pid || {};
      const movieName = item.movie_name || mainPid.movie_name || mainPid.name;
      const status = item.downloaded_label || (item.downloaded === 0 ? "Not downloaded" : "Downloaded");
      console.log(
        `${item.id}\t${status}\t${movieName}\t${item.not_valid_before} ~ ${item.not_valid_after}\t${item.batch_name}`
      );
    }
  } else if (commandName === "download") {
    if (result.files) {
      console.log(`Download complete: ${result.total} files`);
      for (const item of result.files) console.log(item.path);
    } else {
      console.log(result.path);
    }
  } else if (commandName === "link") {
    console.log(result.url);
    if (result.cookies) console.log(`Cookie: ${result.cookies}`);
  } else {
    printJson(result);
  }
}

const program = new Command();
program
  .name("kdm")
  .description("KDM key management TypeScript tool")
  .option("--json", "Output as JSON for external programs to parse")
  .option("--auto-login", "Cookie are missing or invalid, log in automatically with the given account and password")
  .option("--username <username>", "Login account. Required for login or --auto-login")
  .option("--password <password>", "Login password. Required for login or --auto-login");

const loginCommand = program
  .command("login")
  .description("Log in and refresh cookies.json")
  .argument("[username]", "Login account")
  .argument("[password]", "Login password")
  .option("--username <username>", "Login account")
  .option("--password <password>", "Login password");
loginCommand.action(async () => {
    const options = loginCommand.opts();
    const globals = program.opts();
    clearCachedPasscode();
    const username = options.username || globals.username || argvValue("username") || loginPositionalValue(0);
    const password = options.password || globals.password || argvValue("password") || loginPositionalValue(1);
    const ok = await doBrowserLogin(username, password, globals.json, false);
    if (!ok) throw new Error("Browser login failed");
    success(loginCommand, { cookie_file: COOKIE_FILE });
    process.exit(0);
  });

const logoutCommand = program
  .command("logout")
  .description("Clear local cookies.json");
logoutCommand.action(() => {
    success(logoutCommand, {
      removed: clearCookies(),
      cookie_file: COOKIE_FILE,
      passcode_removed: clearCachedPasscode()
    });
  });

const userCommand = program
  .command("user")
  .description("Get the current logged-in account");
userCommand.action(async () => {
    const { session, apiBase } = await withSession(userCommand);
    success(userCommand, await getCurrentUser(session, apiBase));
  });

const filmsCommand = program
  .command("films")
  .description("Get the filterable film list")
  .option("--keyword <keyword>", "Filter by film name or PID");
filmsCommand.action(async () => {
    const options = filmsCommand.opts();
    const { session, apiBase } = await withSession(filmsCommand);
    const optionsMap = await getHeadformOptions(session, apiBase);
    let films = optionsMap.pid || [];
    if (options.keyword) {
      const key = String(options.keyword).toLowerCase();
      films = films.filter(
        (item: any) =>
          String(item.label || "").toLowerCase().includes(key) ||
          String(item.value || "").toLowerCase().includes(key)
      );
    }
    success(filmsCommand, { total: films.length, data: films });
  });

const listCommand = addCommonFilters(
  program
    .command("list")
    .description("Get key list")
    .option("--page <page>", "Page number", parseNumber, 1)
    .option("--pagesize <pagesize>", "Page size", parseNumber, 20)
    .option("--compact", "Output compact fields")
);
listCommand.action(async () => {
  const options = listCommand.opts();
  const { session, apiBase } = await withSession(listCommand);
  const result = await listKdm(session, apiBase, options);
  success(
    listCommand,
    options.compact
      ? {
          pageinfo: result.pageinfo || {},
          headerinfo: result.headerinfo || {},
          data: (result.data || []).map(compactItem)
        }
      : result
  );
});

const searchCommand = addCommonFilters(
  program
    .command("search")
    .description("Query keys")
    .argument("[keyword]", "Keyword; matches film name, batch name, PID or ID")
    .option("--limit <limit>", "Max items to return", parseNumber)
    .option("--raw", "Output raw platform entries")
);
searchCommand.action(async (keyword) => {
  const options = searchCommand.opts();
  const { session, apiBase } = await withSession(searchCommand);
  let items = await searchKdm(session, apiBase, keyword, options);
  if (options.limit) items = items.slice(0, options.limit);
  success(searchCommand, { total: items.length, data: options.raw ? items : items.map(compactItem) });
});

const downloadCommand = addCommonFilters(
  program
    .command("download")
    .description("Download key")
    .argument("[pack_id]", "Key ID; omit it and pass --all to download in bulk")
    .option("--all", "Download matches in bulk; matches not-yet-downloaded by default")
    .option("--dir <dir>", "Save directory")
    .option("--keyword <keyword>", "Filter by keyword when downloading in bulk")
    .option("--limit <limit>", "Max items to download in bulk", parseNumber)
);
downloadCommand.action(async (packId) => {
  const options = downloadCommand.opts();
  const { session, apiBase } = await withSession(downloadCommand);
  if (options.all) {
    const files = await downloadMany(session, apiBase, {
      saveDir: options.dir,
      downloaded: options.downloaded ?? 0,
      pid: options.pid,
      category: options.category,
      term: options.term,
      keyword: options.keyword,
      limit: options.limit
    });
    success(downloadCommand, { total: files.length, files });
    return;
  }
  if (!packId) throw new Error("download Specify pack_id, or use --all");
  success(downloadCommand, { id: packId, path: await downloadKdm(session, packId, apiBase, { saveDir: options.dir }) });
});

const linkCommand = program
  .command("link")
  .description("Get key download link")
  .argument("<pack_id>", "Keys ID")
  .option("--no-auth", "Only output the URL and passcode, not Cookie/Header");
linkCommand.action(async (packId) => {
    const options = linkCommand.opts();
    const { session, apiBase } = await withSession(linkCommand);
    success(linkCommand, await getDownloadLink(session, packId, apiBase, { includeAuth: !options.noAuth }));
  });

program.parseAsync(process.argv).catch((error) => {
  const json = process.argv.includes("--json");
  if (json) printJson({ success: false, error: String(error.message || error) });
  else console.error(`[ERROR] ${error.message || error}`);
  process.exit(1);
});
