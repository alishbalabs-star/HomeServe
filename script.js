// ===== Storage =====
// Prototype: data is saved in this browser (localStorage). A live site would use a server + database.
const KEY = "hs_db", SKEY = "hs_session";
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
let db = read(KEY) || { users: [], requests: [], offers: [], bookings: [] };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) {} };

const $ = (id) => document.getElementById(id);
const rs = (n) => "Rs " + Math.round(n).toLocaleString("en-US");
const uid = () => Math.random().toString(36).slice(2, 10);
const usr = (id) => db.users.find((u) => u.id === id);
const rq = (id) => db.requests.find((r) => r.id === id);
const bk = (id) => db.bookings.find((b) => b.id === id);
const score = (p) => 0.4 * ((p.rating || 3.5) / 5) + 0.3 * (p.proximity || 0.5) + 0.15 * (p.speed || 0.5) + 0.15 * (p.completion || 0.5);
const basePrice = { Plumbing: 2500, Electrical: 3000, Cleaning: 2000 };
const STAGES = ["Booked", "On the way", "Your provider has arrived", "Work finished. Waiting for customer to confirm", "Completed"];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text; // textContent keeps user input safe
  return e;
}
function toast(t) {
  $("toast").textContent = t;
  $("toast").classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $("toast").classList.remove("show"), 2600);
}
function pick(group, attr, value) {
  group.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset[attr] === value));
}

// ===== Passwords: salted + hashed, never stored as plain text =====
async function hashPw(pw, salt) {
  if (window.crypto && crypto.subtle) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" }, key, 256);
    return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  let h = 5381; // weak fallback for very old browsers, prototype only
  for (const c of salt + pw) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return "x" + h;
}
async function mk(name, phone, pw, role, extra = {}) {
  const salt = uid() + uid();
  const u = { id: uid(), name, phone, role, status: "active", salt, hash: pw ? await hashPw(pw, salt) : null, ...extra };
  db.users.push(u);
  return u;
}
async function seed() {
  if (db.users.length) return;
  await mk("Sara Khan", "03001234567", "demo1234", "customer");
  await mk("Ali Raza", "03007654321", "demo1234", "provider", { skill: "Plumbing", rating: 4.8, n: 10, proximity: 0.7, speed: 0.9, completion: 0.95 });
  await mk("Admin", "admin", "admin1234", "admin");
  // Demo providers: they reply to requests automatically so you can test alone. They cannot log in.
  const bots = [["Usman Khan", "Plumbing", 4.2, 0.9, 0.6, 0.85], ["Hamza Sheikh", "Plumbing", 4.5, 0.6, 0.8, 0.9], ["Bilal Ahmed", "Electrical", 4.6, 0.8, 0.8, 0.9],
    ["Faisal Noor", "Electrical", 4.3, 0.9, 0.7, 0.88], ["Sana Tariq", "Cleaning", 4.9, 0.6, 0.7, 0.98], ["Hina Malik", "Cleaning", 4.4, 0.85, 0.8, 0.9]];
  await Promise.all(bots.map((b, i) => mk(b[0], "demo" + i, null, "provider", { demo: true, skill: b[1], rating: b[2], n: 10, proximity: b[3], speed: b[4], completion: b[5] })));
  save();
}

// ===== State and screens =====
let user = null, mode = "in", role = "customer", trail = ["login"], scr = "login", curReq, curBooking, selected, stars = 5, lastOffers = -1, lastChat = -1;
const homeOf = (r) => (r === "customer" ? "home" : r);
// Each role can only open its own screens
const OK = { customer: ["home", "mine", "details", "offers", "book", "track", "review"], provider: ["provider", "track"], admin: ["admin"] };

function go(name, back) {
  if (!user) name = "login";
  else if (name === "login" || !OK[user.role].includes(name)) name = homeOf(user.role);
  scr = name; lastOffers = lastChat = -1;
  document.querySelectorAll(".screen").forEach((s) => s.classList.add("hidden"));
  $(name).classList.remove("hidden");
  if (!back) trail.push(name);
  $("back").classList.toggle("hidden", ["login", "home", "provider", "admin", "review"].includes(name));
  window.scrollTo(0, 0);
  ({ provider: renderJobs, admin: renderAdmin, mine: renderMine, track: renderTrack, offers: renderOffers })[name]?.();
}
$("back").addEventListener("click", () => {
  trail.pop();
  go(trail[trail.length - 1] || homeOf(user.role), true);
});

// ===== Login and sign-up =====
function setMode(m) {
  mode = m;
  pick($("authTabs"), "mode", m);
  $("signupOnly").classList.toggle("hidden", m === "in");
  $("authBtn").textContent = m === "in" ? "Log in" : "Create account";
  $("pass").autocomplete = m === "in" ? "current-password" : "new-password";
  $("authError").classList.add("hidden");
}
$("authTabs").addEventListener("click", (e) => e.target.dataset.mode && setMode(e.target.dataset.mode));
$("roles").addEventListener("click", (e) => {
  if (!e.target.dataset.role) return;
  role = e.target.dataset.role;
  pick($("roles"), "role", role);
  $("skillBox").classList.toggle("hidden", role !== "provider");
});
function authError(msg) { $("authError").textContent = msg; $("authError").classList.remove("hidden"); }

$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("authBtn").disabled = true;
  try { await auth(); } finally { $("authBtn").disabled = false; }
});
async function auth() {
  db = read(KEY) || db;
  const phone = $("phone").value.replace(/[\s-]/g, "").toLowerCase(), pass = $("pass").value;
  const found = db.users.find((u) => u.phone === phone);
  if (mode === "in") {
    if (found && found.until > Date.now()) return authError("Too many wrong tries. Please wait a minute.");
    const ok = found && found.hash && found.status !== "rejected" && (await hashPw(pass, found.salt)) === found.hash;
    if (!ok) {
      if (found && found.hash) { found.tries = (found.tries || 0) + 1; if (found.tries >= 5) { found.until = Date.now() + 60000; found.tries = 0; } save(); }
      return authError("Phone number or password is wrong. Check them and try again.");
    }
    found.tries = 0; save();
    return login(found);
  }
  const name = $("name").value.trim();
  if (name.length < 2) return authError("Please enter your full name.");
  if (!/^\d{10,13}$/.test(phone)) return authError("Enter a valid phone number (digits only).");
  if (pass.length < 8 || !/[a-z]/i.test(pass) || !/\d/.test(pass)) return authError("Password needs 8+ characters with letters and a number.");
  if (found) return authError("This number already has an account. Tap Log in instead.");
  const acc = await mk(name, phone, pass, role, role === "provider" ? { skill: $("skill").value, status: "pending", rating: 0, n: 0 } : {});
  save();
  login(acc);
}
document.querySelectorAll("[data-demo]").forEach((b) => b.addEventListener("click", () => {
  const [p, pw] = b.dataset.demo.split("|");
  setMode("in");
  $("phone").value = p; $("pass").value = pw;
  $("authForm").requestSubmit();
}));

function login(acc, quiet) {
  user = acc;
  try { localStorage.setItem(SKEY, JSON.stringify({ id: acc.id, exp: Date.now() + 8 * 36e5 })); } catch (e) {} // stay logged in for 8 hours
  $("authForm").reset();
  setMode("in");
  $("who").textContent = "Hi, " + acc.name.split(" ")[0];
  [("who"), "logout"].forEach((id) => $(id).classList.remove("hidden"));
  trail = [homeOf(acc.role)];
  go(trail[0], true);
  if (!quiet) toast("You’re logged in.");
}
$("logout").addEventListener("click", () => {
  user = selected = null; curReq = curBooking = null;
  try { localStorage.removeItem(SKEY); } catch (e) {}
  ["who", "logout"].forEach((id) => $(id).classList.add("hidden"));
  trail = ["login"];
  go("login", true);
});

// ===== Customer: request a service =====
document.querySelectorAll(".tile").forEach((t) => t.addEventListener("click", () => {
  curCat = t.dataset.cat;
  $("detailsTitle").textContent = `${curCat}: tell us what’s wrong`;
  $("price").value = basePrice[curCat];
  updateHint();
  go("details");
}));
let curCat;
$("mineBtn").addEventListener("click", () => go("mine"));
function urgent() { return /leak|spark|burst|flood|shock|urgent|smoke/i.test($("description").value); }
function updateHint() {
  const base = basePrice[curCat] + (urgent() ? 500 : 0);
  $("estimate").textContent = `${urgent() ? "Sounds urgent. " : ""}Most jobs like this cost ${rs(base - 500)} to ${rs(base + 500)}.`;
}
$("description").addEventListener("input", updateHint);
$("photo").addEventListener("change", () => {
  const f = $("photo").files[0];
  if (!f) return $("preview").classList.add("hidden");
  if (!f.type.startsWith("image/") || f.size > 5 * 1024 * 1024) {
    toast("Please choose an image under 5 MB.");
    $("photo").value = "";
    return $("preview").classList.add("hidden");
  }
  $("preview").src = URL.createObjectURL(f);
  $("preview").classList.remove("hidden");
});

$("requestForm").addEventListener("submit", (e) => {
  e.preventDefault();
  db = read(KEY) || db;
  const r = { id: uid(), cid: user.id, cat: curCat, desc: $("description").value.trim(), address: $("address").value.trim(), price: +$("price").value, status: "open", t: Date.now() };
  db.requests.unshift(r);
  // Demo providers reply one by one; real providers reply from their own login
  db.users.filter((u) => u.demo && u.skill === r.cat).sort((a, b) => score(b) - score(a)).forEach((p, i) => db.offers.push({
    id: uid(), rid: r.id, pid: p.id, eta: Math.round(8 + (1 - p.proximity) * 40), at: Date.now() + 800 + i * 1000,
    price: Math.round((r.price * (0.92 + (1 - score(p)) * 0.5)) / 50) * 50 }));
  save();
  $("requestForm").reset(); $("preview").classList.add("hidden");
  curReq = r.id;
  go("offers");
});

function renderMine() {
  const box = $("mineList"); box.innerHTML = "";
  const mine = db.requests.filter((r) => r.cid === user.id);
  if (!mine.length) return box.append(el("p", "sub", "Nothing yet. Book your first service from the home screen."));
  mine.forEach((r) => {
    const b = db.bookings.find((x) => x.rid === r.id);
    const card = el("div", "card");
    card.append(el("strong", "", `${r.cat}: ${r.desc}`), el("div", "meta", b ? `${usr(b.pid).name} · ${STAGES[b.stage]}` : "Waiting for you to choose an offer"));
    const btn = el("button", "btn light", b ? "Open" : "See offers");
    btn.addEventListener("click", () => { if (b) { curBooking = b.id; go("track"); } else { curReq = r.id; go("offers"); } });
    card.append(btn); box.append(card);
  });
}

// ===== Customer: offers =====
function renderOffers() {
  const r = rq(curReq);
  if (!r) return go("home", true);
  const all = db.offers.filter((o) => o.rid === r.id), shown = all.filter((o) => o.at <= Date.now())
    .sort((a, b) => score(usr(b.pid)) - score(usr(a.pid)));
  $("offerStatus").textContent = !shown.length ? "Looking for providers near you…" : shown.length < all.length ? "More offers are coming in…" : `${shown.length} offer${shown.length > 1 ? "s" : ""}. Tap one to book. More may still arrive.`;
  if (shown.length === lastOffers) return;
  lastOffers = shown.length;
  $("quotes").innerHTML = "";
  shown.forEach((o, i) => {
    const p = usr(o.pid), card = el("div", "card" + (i === 0 ? " best" : "")), top = el("div", "top"), name = el("div");
    const strong = el("strong", "", p.name);
    if (i === 0) strong.append(el("span", "badge", "Best match"));
    name.append(strong, el("div", "meta", `${p.n ? "★ " + p.rating.toFixed(1) : "New"} · ${o.eta} min away · ID verified`));
    top.append(name, el("div", "price", rs(o.price)));
    const btn = el("button", "btn", "Choose " + p.name.split(" ")[0]);
    btn.addEventListener("click", () => {
      if (rq(r.id).status !== "open") return toast("This job is already booked.");
      selected = o;
      $("chosen").textContent = `${p.name} · ${rs(o.price)}`;
      go("book");
    });
    card.append(top, btn); $("quotes").append(card);
  });
}

// ===== Customer: book and pay (test) =====
for (let i = 0; i < 4; i++) {
  const d = new Date(Date.now() + i * 864e5);
  const b = el("button", "chip" + (i ? "" : " on"), i ? d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "Today");
  b.dataset.day = d.toDateString();
  $("days").append(b);
}
$("days").addEventListener("click", (e) => e.target.dataset.day && pick($("days"), "day", e.target.dataset.day));
$("slots").addEventListener("click", (e) => e.target.dataset.slot && pick($("slots"), "slot", e.target.dataset.slot));

$("payButton").addEventListener("click", () => {
  db = read(KEY) || db;
  const day = $("days").querySelector(".on"), slot = $("slots").querySelector(".on").dataset.slot, r = rq(selected.rid);
  if (r.status !== "open") return toast("This job is already booked.");
  if (db.bookings.some((x) => x.pid === selected.pid && x.dayKey === day.dataset.day && x.slot === slot && x.stage < 4)) return toast("That time is taken. Please pick another.");
  const b = { id: uid(), rid: r.id, cid: user.id, pid: selected.pid, price: selected.price, eta: selected.eta, day: day.textContent, dayKey: day.dataset.day, slot, stage: 0, pay: "held", chat: [] };
  db.bookings.push(b); r.status = "booked"; save();
  curBooking = b.id;
  trail = ["home", "mine", "track"];
  go("track", true);
  toast("Booked. Your money is safe until the job is done.");
});

// ===== Tracking (customer and provider share this screen) =====
const route = $("route"), pro = $("pro"), len = route.getTotalLength();
function moveTo(t) {
  const pt = route.getPointAtLength(len * t);
  pro.setAttribute("cx", pt.x); pro.setAttribute("cy", pt.y);
}
function renderTrack() {
  const b = bk(curBooking);
  if (!b) return go("home", true);
  const isP = user.role === "provider", pv = usr(b.pid), cu = usr(b.cid), r = rq(b.rid), cut = Math.round(b.price * 0.12);
  $("status").textContent = b.stage === 1 ? `On the way · about ${b.eta} min` : STAGES[b.stage];
  $("jobInfo").textContent = `${isP ? cu.name : pv.name} · ${b.day}, ${b.slot}` + (isP ? ` · ${r.address}` : "");
  $("bar").style.width = [10, 40, 70, 90, 100][b.stage] + "%";
  moveTo([0, 0.5, 1, 1, 1][b.stage]);
  $("payStatus").textContent = b.pay === "held" ? `Held by HomeServe (${rs(b.price)})` : `Released: ${rs(b.price - cut)} to provider`;
  $("trackButton").classList.toggle("hidden", isP || !pv.demo || b.stage >= 3);
  const next = ["Start travelling", "I’ve arrived", "Mark work finished"][b.stage];
  $("stageButton").classList.toggle("hidden", !isP || !next);
  $("stageButton").textContent = next || "";
  $("completeButton").classList.toggle("hidden", isP);
  $("completeButton").disabled = b.stage !== 3;
  $("doneHint").textContent = !isP && b.stage < 3 ? "You can confirm once the provider marks the work finished." : "";
  if (b.chat.length !== lastChat) {
    lastChat = b.chat.length;
    $("chat").innerHTML = "";
    b.chat.forEach((m) => $("chat").append(el("p", m.from === user.id ? "me" : "", m.text)));
    $("chat").scrollTop = 1e6;
  }
}
$("stageButton").addEventListener("click", () => { const b = bk(curBooking); b.stage++; save(); renderTrack(); toast("Customer notified."); });
$("trackButton").addEventListener("click", () => { const b = bk(curBooking); b.stage = Math.min(3, b.stage + 1); save(); renderTrack(); });
$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("message").value.trim(), b = bk(curBooking);
  if (!text) return;
  b.chat.push({ from: user.id, text: text.slice(0, 300) }); save();
  $("message").value = "";
  const other = usr(user.role === "provider" ? b.cid : b.pid), id = b.id;
  if (other.demo) setTimeout(() => { bk(id).chat.push({ from: other.id, text: "Okay, noted. See you soon." }); save(); if (scr === "track") renderTrack(); }, 800);
  renderTrack();
});
$("completeButton").addEventListener("click", () => {
  const b = bk(curBooking);
  if (b.stage !== 3) return;
  b.stage = 4; b.pay = "released"; rq(b.rid).status = "done"; save();
  $("reviewForm").classList.remove("hidden"); $("thanks").classList.add("hidden");
  go("review");
});

// ===== Review =====
for (let i = 1; i <= 5; i++) {
  const b = el("button", "on", "★");
  b.type = "button"; b.dataset.n = i; b.setAttribute("aria-label", i + " stars");
  $("stars").append(b);
}
$("stars").addEventListener("click", (e) => {
  if (!e.target.dataset.n) return;
  stars = +e.target.dataset.n;
  [...$("stars").children].forEach((b, i) => b.classList.toggle("on", i < stars));
});
$("reviewForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const b = bk(curBooking), p = usr(b.pid);
  b.stars = stars; p.rating = ((p.rating || 0) * (p.n || 0) + stars) / ((p.n || 0) + 1); p.n = (p.n || 0) + 1; save();
  $("reviewForm").classList.add("hidden");
  $("thanksText").textContent = `Thank you! You gave ${stars} star${stars > 1 ? "s" : ""}.`;
  $("thanks").classList.remove("hidden");
});
$("again").addEventListener("click", () => { trail = ["home"]; go("home", true); });

// ===== Provider =====
function renderJobs() {
  const box = $("requests"), mine = $("myjobs");
  box.innerHTML = ""; mine.innerHTML = "";
  if (user.status === "pending") { box.append(el("div", "card", "Your account is waiting for admin approval. You’ll see jobs here once you’re approved.")); return; }
  const open = db.requests.filter((r) => r.status === "open" && r.cat === user.skill);
  if (!open.length) box.append(el("p", "sub", "No new jobs right now."));
  open.forEach((r) => {
    const sent = db.offers.find((o) => o.rid === r.id && o.pid === user.id);
    const card = el("div", "card");
    card.append(el("strong", "", `${r.cat} · customer offers ${rs(r.price)}`), el("div", "meta", r.desc), el("div", "meta", "Address is shared once you’re booked."));
    if (sent) card.append(el("div", "badge", `Offer sent: ${rs(sent.price)}`));
    else {
      const input = el("input"); input.type = "number"; input.min = 500; input.value = r.price; input.setAttribute("aria-label", "Your price in rupees");
      const send = el("button", "btn", "Send my price");
      send.addEventListener("click", () => {
        const price = +input.value;
        if (!(price >= 500)) return toast("Enter a price of Rs 500 or more.");
        db = read(KEY) || db;
        db.offers.push({ id: uid(), rid: r.id, pid: user.id, price, eta: 20, at: Date.now() }); save();
        toast(`Offer of ${rs(price)} sent`); renderJobs();
      });
      card.append(input, send);
    }
    box.append(card);
  });
  const jobs = db.bookings.filter((b) => b.pid === user.id);
  if (!jobs.length) mine.append(el("p", "sub", "Booked jobs will appear here."));
  jobs.forEach((b) => {
    const card = el("div", "card");
    card.append(el("strong", "", `${usr(b.cid).name} · ${rs(b.price)}`), el("div", "meta", `${b.day}, ${b.slot} · ${STAGES[b.stage]}`));
    const btn = el("button", "btn light", "Open job");
    btn.addEventListener("click", () => { curBooking = b.id; go("track"); });
    card.append(btn); mine.append(card);
  });
}

// ===== Admin =====
function renderAdmin() {
  const done = db.bookings.filter((b) => b.stage === 4);
  $("jobs").textContent = done.length;
  $("earned").textContent = rs(done.reduce((s, b) => s + Math.round(b.price * 0.12), 0));
  $("pending").innerHTML = "";
  const waiting = db.users.filter((u) => u.role === "provider" && u.status === "pending");
  if (!waiting.length) return $("pending").append(el("p", "sub", "Nobody is waiting. New provider sign-ups appear here."));
  waiting.forEach((p) => {
    const card = el("div", "card");
    card.append(el("strong", "", `${p.name} · ${p.skill}`), el("div", "meta", "Phone: " + p.phone));
    const ok = el("button", "btn", "Approve"), no = el("button", "btn light", "Reject");
    ok.addEventListener("click", () => { p.status = "active"; save(); toast(`${p.name} approved`); renderAdmin(); });
    no.addEventListener("click", () => { p.status = "rejected"; save(); toast(`${p.name} rejected`); renderAdmin(); });
    card.append(ok, no); $("pending").append(card);
  });
}

// ===== Live refresh: new offers, status changes and messages show up by themselves =====
setInterval(() => {
  if (!user) return;
  db = read(KEY) || db;
  user = usr(user.id) || user;
  if (scr === "offers") renderOffers();
  else if (scr === "track") renderTrack();
  else if (scr === "admin") renderAdmin();
  else if (scr === "provider" && document.activeElement.tagName !== "INPUT") renderJobs();
}, 1500);

// ===== Start =====
(async () => {
  await seed();
  const s = read(SKEY), u = s && s.exp > Date.now() && usr(s.id);
  if (u && u.status !== "rejected") login(u, true);
})();
