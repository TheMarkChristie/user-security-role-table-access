const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "webresource", "prx3_UserSecurityRoleTableAccess.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(
  /if\(document\.readyState === "loading"\)[\s\S]*?else init\(\);/,
  "globalThis.app = { applyTheme, initTheme, S, makeApi, chooseUsers, closeModal, loadOrg, userSearchPath, start, checkCallerAdmin, paintAdminNotes, friendlyError, countScope, isLargeLoad, confirmLargeLoad };"
);

// Small DOM double for the startup dialog; no browser or third-party test dependencies.
class Node {
  constructor(tag, document) {
    this.tagName = tag;
    this.document = document;
    this.children = [];
    this.events = {};
    this.attributes = {};
    this.disabled = false;
    this.className = "";
    this.textContent = "";
    this._value = undefined;
    this.classList = {
      toggle: (name, force) => {
        const classes = new Set(this.className.split(" ").filter(Boolean));
        if (force) classes.add(name); else classes.delete(name);
        this.className = [...classes].join(" ");
      }
    };
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "value") this._value = String(value);
  }
  get value() {
    if (this._value !== undefined) return this._value;
    return this.tagName === "select" && this.children.length ? this.children[0].value : "";
  }
  set value(value) { this._value = value; }
  get options() { return this.children; }
  get selectedIndex() { return this.options.findIndex(option => option.value === this.value); }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children[this.children.length - 1]; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parent = null;
    if (this.tagName === "select" && !this.children.length) this._value = undefined;
  }
  remove() { if (this.parent) this.parent.removeChild(this); }
  focus() { this.document.activeElement = this; }
  addEventListener(name, handler) { (this.events[name] ||= []).push(handler); }
  async dispatch(name, values = {}) {
    for (const handler of this.events[name] || []) {
      await handler({ target: this, preventDefault() {}, ...values });
    }
  }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  querySelectorAll(selector) {
    return this.descendants().filter(node => selector.split(",").some(part => {
      if (part === "input[type=radio]") return node.tagName === "input" && node.attributes.type === "radio";
      return node.tagName === part;
    }));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function memoryStorage() {
  const items = new Map();
  return { getItem: k => items.has(k) ? items.get(k) : null, setItem: (k, v) => items.set(k, String(v)), removeItem: k => items.delete(k) };
}

function appContext(toolbox = null) {
  const document = {
    activeElement: null,
    createElement(tag) { return new Node(tag, this); },
    createTextNode(text) { const node = new Node("#text", this); node.textContent = text; return node; },
    getElementById(id) {
      return [this.body, ...this.body.descendants()].find(node => node.attributes.id === id) || null;
    },
    addEventListener() {}
  };
  document.body = new Node("body", document);
  document.body.dataset = {};
  for (const id of ["boot", "bootMain", "bootSub", "tabUsers", "tabPerms", "tabCols", "tabCopy", "adminNote", "needsAdmin", "connMode", "connOrg", "connUser"]) {
    const node = document.createElement("div");
    node.setAttribute("id", id);
    document.body.appendChild(node);
  }
  const context = vm.createContext({
    document, window: { dataverseAPI: toolbox }, console, URL, setTimeout, sessionStorage: memoryStorage(), localStorage: memoryStorage(),
    location: { hostname: "example.crm.dynamics.com" }
  });
  vm.runInContext(script, context);
  return { ...context.app, document, context };
}

function id(n) { return "00000000-0000-0000-0000-" + String(n).padStart(12, "0"); }
function user(n) {
  return { systemuserid: id(n), fullname: "User " + n, domainname: "domain\\user" + n,
    internalemailaddress: "user" + n + "@example.test", accessmode: 0, isdisabled: false,
    systemuserroles_association: [], teammembership_association: [] };
}

function orgApi({ users = [user(1)], viewUsers = users, rejectExpand = false } = {}) {
  const requests = [];
  const membership = [];
  return {
    requests, membership,
    whoAmI: async () => ({}),
    getAll: async request => {
      requests.push(request);
      if (/^systemusers\?(savedQuery|userQuery)=/.test(request)) return viewUsers;
      return [];
    },
    getAllTolerant: async (build, required, optional, pageSize, onPage) => {
      const request = decodeURIComponent(build(required.concat(optional)));
      requests.push(request);
      if (!request.startsWith("systemusers?")) return [];
      if (rejectExpand && request.includes("$expand")) throw new Error("Expansion refused");
      const selected = [...request.matchAll(/systemuserid eq ([\w-]+)/g)].map(match => match[1]);
      const rows = selected.length ? users.filter(row => selected.includes(row.systemuserid)) : users;
      if (onPage) onPage(rows.length);
      return rows;
    },
    userRoles: async userId => { membership.push(userId); return []; },
    userTeams: async () => [],
    teamRoles: async () => []
  };
}

test("startup dialog defaults to search and performs no reads until requested", async () => {
  const app = appContext();
  let reads = 0;
  app.S.api = { get: async () => { reads++; return { value: [] }; } };
  const pending = app.chooseUsers();
  const dialog = app.document.getElementById("modalBack");
  assert.equal(app.document.getElementById("loadMode-search").checked, true);
  assert.equal(reads, 0);
  assert.equal(dialog.querySelector("form").querySelector("button").disabled, true);
  assert.equal(dialog.querySelectorAll("button").at(-1).disabled, true);
  app.closeModal();
  assert.equal(await pending, null);
  assert.equal(reads, 0);
});

test("name/email/domain search escapes input, is bounded, and requires one selected result", async () => {
  const app = appContext();
  const requests = [];
  app.S.api = { get: async request => { requests.push(request); return { value: [user(1), user(2)] }; } };
  const pending = app.chooseUsers();
  const input = app.document.getElementById("loadSearch");
  input.value = " O'Neil & domain\\ ";
  await input.dispatch("input");
  const dialog = app.document.getElementById("modalBack");
  await dialog.querySelector("form").dispatch("submit");
  const request = decodeURIComponent(requests[0]);
  assert.match(request, /contains\(fullname,'O''Neil & domain\\'\)/);
  assert.match(request, /contains\(internalemailaddress,/);
  assert.match(request, /contains\(domainname,/);
  assert.match(request, /\$top=51$/);
  assert.doesNotMatch(request, /\$expand|azureactivedirectoryobjectid/);
  const load = dialog.querySelectorAll("button").at(-1);
  assert.equal(load.disabled, true);
  await app.document.getElementById("loadResults").querySelectorAll("input[type=radio]")[1].dispatch("change");
  assert.equal(load.disabled, false);
  await load.dispatch("click");
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { mode: "search", ids: [id(2)] });
});

test("search shows at most 50 results with an explicit truncation notice", async () => {
  const app = appContext();
  app.S.api = { get: async () => ({ value: Array.from({ length: 51 }, (_, n) => user(n)) }) };
  const pending = app.chooseUsers();
  const input = app.document.getElementById("loadSearch");
  input.value = "User";
  await input.dispatch("input");
  const dialog = app.document.getElementById("modalBack");
  await dialog.querySelector("form").dispatch("submit");
  assert.equal(app.document.getElementById("loadResults").querySelectorAll("input[type=radio]").length, 50);
  assert.match(dialog.querySelector("form").querySelector("p").textContent, /refine your search/);
  app.closeModal();
  await pending;
});

test("changing search text discards an in-flight response and clears the old selection", async () => {
  const app = appContext();
  let finish;
  app.S.api = { get: () => new Promise(resolve => { finish = resolve; }) };
  const pending = app.chooseUsers();
  const input = app.document.getElementById("loadSearch");
  input.value = "First";
  await input.dispatch("input");
  const dialog = app.document.getElementById("modalBack");
  const searching = dialog.querySelector("form").dispatch("submit");
  input.value = "Second";
  await input.dispatch("input");
  finish({ value: [user(1)] });
  await searching;
  assert.equal(app.document.getElementById("loadResults").querySelectorAll("input[type=radio]").length, 0);
  assert.equal(dialog.querySelectorAll("button").at(-1).disabled, true);
  app.closeModal();
  await pending;
});

test("search failures remain visible and permit retry without an all-user fallback", async () => {
  const app = appContext();
  app.S.api = { get: async () => { throw new Error("Denied"); } };
  const pending = app.chooseUsers();
  const input = app.document.getElementById("loadSearch");
  input.value = "User";
  await input.dispatch("input");
  const form = app.document.getElementById("modalBack").querySelector("form");
  await form.dispatch("submit");
  assert.match(form.querySelector("p").textContent, /Could not search users: Denied/);
  assert.equal(form.querySelector("button").disabled, false);
  app.closeModal();
  await pending;
});

test("view discovery is lazy and distinguishes system from accessible personal views", async () => {
  const app = appContext();
  const requests = [];
  app.S.api = { getAll: async request => {
    requests.push(request);
    return [{ savedqueryid: id(3), userqueryid: id(4), name: "My users" }];
  } };
  const pending = app.chooseUsers();
  assert.equal(requests.length, 0);
  const mode = app.document.getElementById("loadMode-view");
  mode.checked = true;
  await mode.dispatch("change");
  assert.match(requests[0], /^savedqueries\?/);
  assert.match(requests[0], /returnedtypecode eq 'systemuser'/);
  const type = app.document.getElementById("loadViewType-personal");
  type.checked = true;
  await type.dispatch("change");
  assert.match(requests[1], /^userqueries\?/);
  const view = app.document.getElementById("loadView");
  view.value = id(4);
  await view.dispatch("change");
  await app.document.getElementById("modalBack").querySelectorAll("button").at(-1).dispatch("click");
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)),
    { mode: "view", viewId: id(4), personal: true, label: "My users" });

  // The next dialog in this environment starts on that choice; the Load button is ready straight away.
  app.S.conn = null;
  const again = app.chooseUsers();
  await new Promise(resolve => setTimeout(resolve, 0));
  const dialog = app.document.getElementById("modalBack");
  assert.equal(app.document.getElementById("loadMode-view").checked, true);
  assert.equal(app.document.getElementById("loadViewType-personal").checked, true);
  assert.equal(app.document.getElementById("loadView").value, id(4));
  const load = dialog.querySelectorAll("button").at(-1);
  assert.equal(load.disabled, false);
  assert.equal(app.document.activeElement, load);
  await load.dispatch("click");
  assert.equal((await again).viewId, id(4));
});

test("a remembered view that is no longer available is not selected", async () => {
  const app = appContext();
  app.context.localStorage.setItem("uae.loadChoice:", JSON.stringify({ mode: "view", viewType: "system", viewId: id(9) }));
  app.S.api = { getAll: async () => [{ savedqueryid: id(3), name: "Other" }] };
  const pending = app.chooseUsers();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(app.document.getElementById("loadMode-view").checked, true);
  assert.equal(app.document.getElementById("loadView").value, "");
  assert.equal(app.document.getElementById("modalBack").querySelectorAll("button").at(-1).disabled, true);
  app.closeModal();
  assert.equal(await pending, null);
});

test("one-user hydration keeps the ID filter on expanded and fallback requests", async () => {
  for (const rejectExpand of [false, true]) {
    const app = appContext();
    const api = orgApi({ users: [user(1), user(2)], rejectExpand });
    app.S.api = api;
    await app.loadOrg({ mode: "search", ids: [id(2)] });
    const requests = api.requests.filter(request => request.startsWith("systemusers?"));
    assert.ok(requests.length);
    for (const request of requests) assert.match(request, new RegExp("systemuserid eq " + id(2)));
    assert.deepEqual(Array.from(app.S.users, row => row._id), [id(2)]);
    assert.deepEqual(api.membership, rejectExpand ? [id(2)] : []);
  }
});

test("native views retain their definition, deduplicate IDs and hydrate bounded batches", async () => {
  for (const personal of [false, true]) {
    const app = appContext();
    const users = Array.from({ length: 51 }, (_, n) => user(n + 1));
    const api = orgApi({ users, viewUsers: users.concat(users[0]) });
    app.S.api = api;
    await app.loadOrg({ mode: "view", viewId: id(99), personal, label: "Users" });
    const requests = api.requests.filter(request => request.startsWith("systemusers?"));
    assert.equal(requests[0], "systemusers?" + (personal ? "userQuery" : "savedQuery") + "=" + id(99));
    assert.equal(requests.length, 3);
    assert.equal([...requests[1].matchAll(/systemuserid eq/g)].length, 50);
    assert.equal([...requests[2].matchAll(/systemuserid eq/g)].length, 1);
    assert.equal(app.S.users.length, 51);
  }
});

test("empty or failed views never fall back to loading all users", async () => {
  const app = appContext();
  const api = orgApi({ viewUsers: [] });
  app.S.api = api;
  await app.loadOrg({ mode: "view", viewId: id(99), label: "Empty" });
  assert.equal(app.S.users.length, 0);
  assert.equal(api.requests.filter(request => request.startsWith("systemusers?$select")).length, 0);
  const failed = appContext();
  failed.S.api = { getAll: async () => { throw new Error("View unavailable"); } };
  await assert.rejects(failed.loadOrg({ mode: "view", viewId: id(99) }), /View unavailable/);
});

test("only an explicit all-user scope permits unfiltered hydration", async () => {
  const app = appContext();
  const api = orgApi({ users: [user(1), user(2)] });
  app.S.api = api;
  await assert.rejects(app.loadOrg(), /Choose which users/);
  assert.equal(api.requests.length, 0);
  await app.loadOrg({ mode: "all" });
  const requests = api.requests.filter(request => request.startsWith("systemusers?"));
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0], /\$filter/);
  assert.equal(app.S.users.length, 2);
});

test("ToolBox and web transports use the same filtered search and native view paths", async () => {
  const toolboxPaths = [];
  const app = appContext({ queryData: async request => { toolboxPaths.push(request); return { value: [] }; } });
  const api = app.makeApi({ baseUrl: "https://example.crm.dynamics.com" });
  await api.get(app.userSearchPath("user@example.test"));
  await api.getAll("systemusers?userQuery=" + id(99), null, 1000);
  assert.match(toolboxPaths[0], /\$filter=/);
  assert.equal(toolboxPaths[1], "systemusers?userQuery=" + id(99));
  const web = appContext();
  const fetchUrls = [];
  web.context.fetch = async url => {
    fetchUrls.push(url);
    return { ok: true, status: 200, text: async () => '{"value":[]}' };
  };
  const webApi = web.makeApi({ baseUrl: "https://example.crm.dynamics.com", token: "test-token" });
  await webApi.get(web.userSearchPath("user@example.test"));
  assert.equal(fetchUrls[0], "https://example.crm.dynamics.com/api/data/v9.2/" + toolboxPaths[0]);
});

function callerApi({ me = { UserId: id(7) }, direct = false, teams = [], teamAdmin = false, fail = false } = {}) {
  const requests = [];
  return {
    requests,
    whoAmI: async () => { if (fail) throw new Error("Offline"); return me; },
    get: async request => {
      requests.push(decodeURIComponent(request));
      const viaTeam = request.includes("teamroles_association");
      return { value: (viaTeam ? teamAdmin : direct) ? [{ roleid: id(1) }] : [] };
    },
    getAll: async request => { requests.push(decodeURIComponent(request)); return teams; }
  };
}

test("caller System Administrator check covers direct and team roles", async () => {
  const app = appContext();
  const direct = callerApi({ direct: true });
  assert.equal(await app.checkCallerAdmin(direct), true);
  assert.equal(direct.requests.length, 1);
  assert.match(direct.requests[0], /_roletemplateid_value eq 627090ff-40a3-4053-8790-584edc5be201/);
  assert.match(direct.requests[0], new RegExp("systemuserroles_association/any\\(u:u/systemuserid eq " + id(7) + "\\)"));
  assert.equal(app.S.meId, id(7));

  const viaTeam = callerApi({ teams: [{ teamid: id(8) }], teamAdmin: true });
  assert.equal(await app.checkCallerAdmin(viaTeam), true);
  assert.match(viaTeam.requests[2], new RegExp("teamroles_association/any\\(t:t/teamid eq " + id(8) + "\\)"));

  assert.equal(await app.checkCallerAdmin(callerApi({ teams: [{ teamid: id(8) }] })), false);
  assert.equal(await app.checkCallerAdmin(callerApi({ fail: true })), null);
  assert.equal(await app.checkCallerAdmin(callerApi({ me: {} })), null);
});

test("System Administrator warnings show only when the caller is not known to be one", () => {
  const app = appContext();
  const note = app.document.getElementById("adminNote");
  const byline = app.document.getElementById("needsAdmin");
  for (const [state, hidden] of [[true, true], [false, false], [null, false]]) {
    app.S.callerIsAdmin = state;
    app.paintAdminNotes();
    assert.equal(note.className.includes("hidden"), hidden);
    assert.equal(byline.className.includes("hidden"), hidden);
    assert.equal(/needs System Administrator/.test(app.friendlyError({ status: 403 })), !hidden);
  }
});

test("Choose users reloads only users, keeping organisation data and its warnings", async () => {
  const app = appContext();
  const api = orgApi({ users: [user(1), user(2)] });
  let whoAmI = 0, teamRoleReads = 0;
  api.whoAmI = async () => { whoAmI++; return {}; };
  api.getAllTolerant = (inner => async (build, ...rest) => {
    const request = build(["teamid"]);
    if (request.startsWith("teams?")) { api.requests.push(request); return [{ teamid: id(50), name: "Sales", teamtype: 0 }]; }
    return inner(build, ...rest);
  })(api.getAllTolerant);
  api.teamRoles = async () => { teamRoleReads++; throw new Error("Denied"); };
  app.S.api = api;
  await app.loadOrg({ mode: "search", ids: [id(1)] });
  const firstRequests = api.requests.length;
  await app.loadOrg({ mode: "search", ids: [id(2)] });
  const again = api.requests.slice(firstRequests);
  assert.deepEqual([whoAmI, teamRoleReads], [1, 1]);
  assert.ok(again.every(request => request.startsWith("systemusers?")), again.join("\n"));
  assert.equal(app.S.users.map(u => u.systemuserid).join(","), id(2));
  assert.equal(app.S.loadWarnings.length, 2, "WhoAmI and team-role warnings survive the user reload");
});

test("a view is counted once and its IDs are reused for loading, with progress against that count", async () => {
  const app = appContext();
  const users = Array.from({ length: 51 }, (_, n) => user(n + 1));
  const api = orgApi({ users, viewUsers: users.concat(users[0]) });
  app.S.api = api;
  const scope = await app.countScope({ mode: "view", viewId: id(99), label: "Users" });
  assert.equal(scope.count, 51);
  assert.equal(app.isLargeLoad(scope), false);
  await app.loadOrg(scope);
  assert.equal(api.requests.filter(request => /savedQuery=/.test(request)).length, 1);
  assert.equal(app.S.users.length, 51);
  assert.equal(app.document.getElementById("bootSub").textContent, "51 / 51 (100%)");
});

test("all users are counted with an aggregate, falling back to a capped $count", async () => {
  const app = appContext();
  const requests = [];
  app.S.api = { get: async request => { requests.push(decodeURIComponent(request)); return { value: [{ n: 12345 }] }; } };
  const exact = await app.countScope({ mode: "all" });
  assert.match(requests[0], /aggregate='count'/);
  assert.deepEqual([exact.count, exact.countAtLeast, app.isLargeLoad(exact)], [12345, false, true]);

  app.S.api = { get: async request => {
    if (request.includes("fetchXml")) throw new Error("AggregateQueryRecordLimit exceeded");
    return { "@odata.count": 5000, value: [] };
  } };
  const capped = await app.countScope({ mode: "all" });
  assert.deepEqual([capped.count, capped.countAtLeast, app.isLargeLoad(capped)], [5000, true, true]);

  app.S.api = { get: async () => { throw new Error("Denied"); } };
  const unknown = await app.countScope({ mode: "all" });
  assert.equal(unknown.count, null);
  assert.equal(app.isLargeLoad(unknown), false);
  assert.equal(app.isLargeLoad({ count: 5000 }), false);
  assert.equal(app.isLargeLoad({ count: 5001 }), true);
});

test("the large-load prompt lets the user opt out or continue", async () => {
  for (const [buttonIndex, expected] of [[0, false], [1, true]]) {
    const app = appContext();
    const pending = app.confirmLargeLoad({ mode: "view", label: "Everyone", count: 6000 });
    const dialog = app.document.getElementById("modalBack");
    assert.match(dialog.descendants().map(node => node.textContent).join(" "), /6,000 users/);
    await dialog.querySelectorAll("button")[buttonIndex].dispatch("click");
    assert.equal(await pending, expected);
  }
});

test("theme preference is remembered and System falls back to the host's look", () => {
  const app = appContext();
  app.document.body.dataset.host = "pptb";
  app.initTheme();
  assert.equal(app.document.body.dataset.theme, "dark");
  app.context.localStorage.setItem("uae.theme", "light");
  app.initTheme();
  assert.equal(app.document.body.dataset.theme, "light");
  app.applyTheme("system");
  assert.equal(app.document.body.dataset.theme, "dark");
});
