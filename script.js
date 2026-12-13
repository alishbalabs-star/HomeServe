// ===== Supabase connection =====
// The anon key is meant to be public. What it can do is limited by Row Level Security
// and by the app_* database functions, which check the login session on the server.
const SUPABASE_URL = "https://espitcerlcmyjlgrbgqx.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVzcGl0Y2VybGNteWpsZ3JiZ3F4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxNjcwNDMsImV4cCI6MjExMjc0MzA0M30.nMwVmZeygJU4MZ4kvNA7qxbwj6_7uqc3aRSWS9hXfs8";
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

// Only the login session token is kept in this browser (so a refresh does not log you out). All data lives in Supabase.
const SKEY = "hs_session";
const readLS = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };

const $ = (id) => document.getElementById(id);
const rs = (n) => "Rs " + Math.round(n).toLocaleString("en-US");

// In-memory copy of what was last fetched from Supabase
const db = { users: [], requests: [], offers: [], bookings: [], reviews: [], openJobs: [], adminDone: [] };
const usr = (id) => db.users.find((u) => u.id === id) || { id, name: "Unknown", role: "customer" };
const bk = (id) => db.bookings.find((b) => b.id === id);
const score = (p) => 0.4 * ((p.rating || 3.5) / 5) + 0.3 * (p.proximity || 0.5) + 0.15 * (p.speed || 0.5) + 0.15 * (p.completion || 0.5);
const basePrice = { Plumbing: 2500, Electrical: 3000, Cleaning: 2000 };
// Charges usually added on top of the customer's amount
const materials = { Plumbing: 300, Electrical: 400, Cleaning: 250 };
const visitFee = (p) => 200 + Math.round((1 - (p.proximity || 0.5)) * 10) * 50; // farther provider, higher fee
const STAGES = ["Booked", "On the way", "Your provider has arrived", "Work finished. Waiting for customer to confirm", "Completed"];

// ===== Supabase helpers =====
const PROFILE_COLS = "id,name,role,status,skill,rating,rating_count,proximity,speed,completion,is_demo,created_at";
const REQ_COLS = "id,customer_id,category,description,price,status,created_at";

function errText(e) { return (e && (e.message || e.details)) || "Something went wrong. Please try again."; }

// Calls a database function (app_*) and returns its result
async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args || {});
  if (error) { console.error(`[Supabase] ${fn} failed:`, error); throw error; }
  return data;
}
// Runs a select query and returns its rows
async function must(query, label) {
  const { data, error } = await query;
  if (error) { console.error(`[Supabase] ${label} failed:`, error); throw error; }
  return data;
}

// Turns database rows into the shapes the screens use
const normUser = (u) => ({
  id: u.id, name: u.name, phone: u.phone, role: u.role, status: u.status, skill: u.skill,
  rating: +u.rating || 0, n: u.rating_count || 0,
  proximity: u.proximity == null ? 0.5 : +u.proximity, speed: u.speed == null ? 0.5 : +u.speed, completion: u.completion == null ? 0.5 : +u.completion,
  demo: !!u.is_demo
});
const normReq = (r) => ({ id: r.id, cid: r.customer_id, cat: r.category, desc: r.description, price: r.price, status: r.status, t: +new Date(r.created_at), ...(r.photo ? { photo: r.photo } : {}) });
const normOffer = (o) => ({ id: o.id, rid: o.request_id, pid: o.provider_id, eta: o.eta_min, work: o.work_price, visit: o.visit_fee, mat: o.materials, price: o.price });
const normBooking = (b) => ({ id: b.id, rid: b.request_id, cid: b.customer_id, pid: b.provider_id, price: b.price, eta: b.eta_min, day: b.day_label, dayKey: b.day_key, slot: b.slot, stage: b.stage, method: b.payment_method, stars: b.stars, comment: b.comment, commPaid: b.commission_paid, t: +new Date(b.created_at) });
const upsert = (list, item) => { const i = list.findIndex((x) => x.id === item.id); if (i < 0) list.push(item); else list[i] = { ...list[i], ...item }; };
const knows = (id) => db.users.some((u) => u.id === id);

async function loadProfiles() {
  const rows = await must(sb.from("profiles").select(PROFILE_COLS), "load profiles");
  db.users = rows.map(normUser);
  console.log(`[Supabase] loaded ${db.users.length} profiles`);
}
async function loadReviews() {
  const rows = await must(sb.from("bookings").select("provider_id,customer_id,comment,created_at").not("comment", "is", null).order("created_at", { ascending: false }).limit(60), "load reviews");
  db.reviews = rows.map((r) => ({ pid: r.provider_id, cid: r.customer_id, comment: r.comment }));
}
async function refreshTop() {
  try { await Promise.all([loadProfiles(), loadReviews()]); renderTop(); }
  catch (e) { console.error("Could not refresh top providers", e); }
}
async function refreshUser() {
  const fresh = await call("app_resume", { p_token: token });
  if (!fresh) throw new Error("Please log in again.");
  user = normUser(fresh);
}
// Photo and street address are loaded only for jobs the person is allowed to see
const addrCache = {};
async function ensureReq(rid) {
  let r = db.requests.find((x) => x.id === rid);
  if (!r || !r.photo) {
    const row = await must(sb.from("requests").select(REQ_COLS + ",photo").eq("id", rid).single(), "load request");
    upsert(db.requests, normReq(row));
  }
  if (!addrCache[rid]) {
    const a = await call("app_job_address", { p_token: token, p_request_id: rid });
    if (a) addrCache[rid] = a;
  }
  r = db.requests.find((x) => x.id === rid);
  return { ...r, address: addrCache[rid] ? addrCache[rid].address : "", mapQ: addrCache[rid] ? addrCache[rid].map_query : "" };
}

// ===== UI helpers =====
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
// Shows an error to the person. quiet = only log it (used for background refresh).
function fail(e, quiet) {
  console.error("[HomeServe]", e);
  if (/log in again/i.test(errText(e))) return forceLogout();
  if (!quiet) toast(errText(e));
}
// Disables a button and shows a loading label while an async action runs
async function withBusy(btn, label, fn) {
  if (!btn || btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { await fn(); } catch (e) { fail(e); }
  finally { btn.disabled = false; if (btn.textContent === label) btn.textContent = old; }
}

// ===== Ratings and reviews =====
// Sample reviews shown until a provider receives a real one.
const SAMPLES = {
  "Ali Raza": ["Fixed our kitchen leak quickly and cleaned up after.", "Nadia, Gulberg"],
  "Usman Khan": ["Fair price and explained the problem clearly.", "Imran, Model Town"],
  "Hamza Sheikh": ["Drain works perfectly now. Very polite.", "Ayesha, DHA"],
  "Bilal Ahmed": ["Sorted the wiring fault on the first visit.", "Kamran, Johar Town"],
  "Faisal Noor": ["Installed two fans neatly and on time.", "Rabia, Cantt"],
  "Sana Tariq": ["The house has never looked this good.", "Mariam, Gulberg"],
  "Hina Malik": ["Careful with our things and very thorough.", "Omar, Wapda Town"]
};
function avatar(p) { return el("span", "avatar", p.name.split(" ").map((w) => w[0]).slice(0, 2).join("")); }
function reviewOf(p) {
  const b = db.reviews.find((x) => x.pid === p.id && x.comment);
  const r = b ? [b.comment, usr(b.cid).name.split(" ")[0]] : SAMPLES[p.name];
  if (!r) return "";
  const q = el("blockquote", "", `“${r[0]}”`); q.append(el("cite", "", r[1])); return q;
}
function ratingEl(p) {
  const w = el("div", "rating");
  if (!p.n) { w.textContent = "New provider"; return w; }
  const s = el("span", "meter", "★★★★★"); s.style.setProperty("--r", (p.rating / 5) * 100 + "%"); s.setAttribute("aria-hidden", "true");
  w.append(s, el("b", "", p.rating.toFixed(1)), el("span", "", `${p.n} rating${p.n > 1 ? "s" : ""}`)); return w;
}
function renderTop() {
  const list = db.users.filter((u) => u.role === "provider" && u.status === "active" && u.n).sort((a, b) => b.rating - a.rating).slice(0, 6);
  document.querySelectorAll(".roster").forEach((box) => {
    box.innerHTML = "";
    list.forEach((p) => {
      const c = el("article", "pro"), head = el("div", "who-row"), t = el("div");
      t.append(el("strong", "", p.name), el("div", "meta", p.skill));
      head.append(avatar(p), t);
      c.append(head, ratingEl(p), reviewOf(p)); box.append(c);
    });
  });
}

// ===== State and screens =====
let user = null, token = null, mode = "in", role = "customer", trail = ["login"], scr = "login", curReq, curBooking, selected, stars = 5, lastOffers = -1, lastChat = -1, offerStart = 0;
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
  if (name === "offers") offerStart = Date.now();
  if (name === "track") $("status").textContent = "Loading…";
  if (name === "login" || name === "home") { renderTop(); refreshTop(); }
  const render = { provider: renderJobs, admin: renderAdmin, mine: renderMine, track: renderTrack, offers: renderOffers }[name];
  if (render) render().catch((e) => fail(e));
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
  const up = m === "up", chips = $("roles").children;
  $("roleLabel").textContent = up ? "Sign up to" : "Log in as";
  chips[0].textContent = up ? "Book services" : "Customer";
  chips[1].textContent = up ? "Offer my services" : "Provider";
}
$("authTabs").addEventListener("click", (e) => e.target.dataset.mode && setMode(e.target.dataset.mode));
$("roles").addEventListener("click", (e) => {
  if (!e.target.dataset.role) return;
  role = e.target.dataset.role;
  pick($("roles"), "role", role);
  $("skillBox").classList.toggle("hidden", role !== "provider");
});
function authError(msg) { $("authError").textContent = msg; $("authError").classList.remove("hidden"); }

$("authForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const btn = $("authBtn");
  withBusy(btn, mode === "in" ? "Logging in…" : "Creating account…", auth);
});
async function auth() {
  $("authError").classList.add("hidden");
  const phone = $("phone").value.replace(/[\s-]/g, "").toLowerCase(), pass = $("pass").value;
  try {
    let res;
    if (mode === "in") {
      res = await call("app_login", { p_phone: phone, p_password: pass, p_role: role });
    } else {
      const name = $("name").value.trim();
      if (name.length < 2) return authError("Please enter your full name.");
      if (!/^\d{10,13}$/.test(phone)) return authError("Enter a valid phone number (digits only).");
      if (pass.length < 8 || !/[a-z]/i.test(pass) || !/\d/.test(pass)) return authError("Password needs 8+ characters with letters and a number.");
      res = await call("app_signup", { p_name: name, p_phone: phone, p_password: pass, p_role: role, p_skill: role === "provider" ? $("skill").value : null });
    }
    if (!res || !res.ok) return authError((res && res.error) || "Could not log in. Please try again.");
    console.log("[Supabase] signed in as", res.user.role);
    await loadProfiles();
    login(normUser(res.user), res.token);
  } catch (e) {
    console.error("[HomeServe] auth failed", e);
    authError("Could not reach the server. Check your internet connection and try again.");
  }
}

function login(acc, tok, quiet) {
  user = acc; token = tok;
  try { localStorage.setItem(SKEY, JSON.stringify({ token: tok, exp: Date.now() + 8 * 36e5 })); } catch (e) {} // stay logged in for 8 hours
  $("authForm").reset();
  setMode("in");
  $("who").textContent = "Hi, " + acc.name.split(" ")[0];
  ["who", "logout"].forEach((id) => $(id).classList.remove("hidden"));
  trail = [homeOf(acc.role)];
  go(trail[0], true);
  if (!quiet) toast("You’re logged in.");
}
function clearSession() {
  user = token = selected = null; curReq = curBooking = null;
  resetRequest();
  try { localStorage.removeItem(SKEY); } catch (e) {}
  ["who", "logout"].forEach((id) => $(id).classList.add("hidden"));
  trail = ["login"];
  go("login", true);
}
function forceLogout() {
  if (!user) return;
  clearSession();
  toast("Your session ended. Please log in again.");
}
$("logout").addEventListener("click", () => {
  const t = token;
  clearSession();
  if (t) call("app_logout", { p_token: t }).catch((e) => console.error("logout", e)); // end the session on the server too
});

// ===== Customer: request a service =====
let curCat;
document.querySelectorAll(".tile").forEach((t) => t.addEventListener("click", () => {
  curCat = t.dataset.cat;
  $("detailsTitle").textContent = `${curCat}: tell us what’s wrong`;
  $("price").value = basePrice[curCat];
  updateHint();
  updateAddressMap();
  go("details");
}));
$("mineBtn").addEventListener("click", () => go("mine"));
function urgent() { return /leak|spark|burst|flood|shock|urgent|smoke/i.test($("description").value); }
function updateHint() {
  const base = basePrice[curCat] + (urgent() ? 500 : 0);
  $("estimate").textContent = `${urgent() ? "Sounds urgent. " : ""}Most jobs like this cost ${rs(base - 500)} to ${rs(base + 500)}.`;
}
$("description").addEventListener("input", updateHint);
let photoData = null, pin = null;
function clearPhoto() {
  photoData = null;
  $("photo").value = "";
  $("preview").classList.add("hidden");
}
$("photo").addEventListener("change", () => {
  const f = $("photo").files[0];
  photoData = null;
  $("preview").classList.add("hidden");
  if (!f) return;
  if (!["image/png", "image/jpeg"].includes(f.type) || f.size > 5 * 1024 * 1024) { toast("Please choose a PNG or JPG under 5 MB."); return clearPhoto(); }
  const img = new Image(), url = URL.createObjectURL(f);
  img.onload = () => {
    // shrink before uploading so it saves quickly
    const k = Math.min(1, 600 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    photoData = c.toDataURL("image/jpeg", 0.7);
    $("preview").src = photoData;
    $("preview").classList.remove("hidden");
    URL.revokeObjectURL(url);
  };
  img.onerror = () => { toast("That image could not be opened. Please choose another."); clearPhoto(); URL.revokeObjectURL(url); };
  img.src = url;
});

document.querySelectorAll("[data-type]").forEach((b) => b.addEventListener("click", () => { $("photo").accept = b.dataset.type; $("photo").click(); }));

// ===== Address and Google Maps (embedded map, no API key needed) =====
const val = (id) => $(id).value.trim();
const mapSrc = (q, z) => `https://maps.google.com/maps?q=${encodeURIComponent(q)}&z=${z}&output=embed`;
function showMap(frame, q, z = 16) {
  if (frame.tagName !== "IFRAME") { frame.textContent = "📍 " + q; return; }
  if (frame.dataset.q === q) return; // don't reload the map on every refresh
  frame.dataset.q = q;
  frame.src = mapSrc(q, z);
}
function updateAddressMap() {
  const q = pin || (val("street") && val("area") && val("city") ? [val("street"), val("area"), val("city")].join(", ") : "");
  // the map is always on screen, so the page never jumps while someone is clicking
  if (q) showMap($("addrMap"), q);
  else showMap($("addrMap"), "Pakistan", 5);
  $("addrLink").href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q || "Pakistan")}`;
}
["street", "area", "city"].forEach((id) => $(id).addEventListener("change", () => { pin = null; updateAddressMap(); }));
$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Location is not available in this browser.");
  navigator.geolocation.getCurrentPosition(
    (p) => { pin = `${p.coords.latitude.toFixed(6)},${p.coords.longitude.toFixed(6)}`; updateAddressMap(); toast("Location added."); },
    () => toast("Could not get your location. Type the address instead."),
    { enableHighAccuracy: true, timeout: 10000 });
});

$("requestForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!photoData) return toast("Please add a photo of the problem.");
  if (!/\d/.test(val("house"))) return toast("Enter your house or flat number.");
  if (["street", "area", "city"].some((id) => val(id).length < 2)) return toast("Please complete your address.");
  if (val("description").length < 5) return toast("Please describe the problem.");
  const btn = $("requestForm").querySelector("button[type=submit]");
  withBusy(btn, "Saving your request…", async () => {
    const address = [val("house"), val("street"), val("area"), val("city")].join(", ") + (val("landmark") ? ` (near ${val("landmark")})` : "");
    const mapQ = pin || [val("house"), val("street"), val("area"), val("city"), "Pakistan"].join(", ");
    const id = await call("app_create_request", {
      p_token: token, p_category: curCat, p_description: val("description"), p_address: address,
      p_map_query: mapQ, p_photo: photoData, p_price: Math.round(+$("price").value)
    });
    console.log("[Supabase] request saved", id);
    resetRequest();
    curReq = id;
    go("offers");
  });
});
function resetRequest() {
  $("requestForm").reset(); clearPhoto(); pin = null;
}

async function renderMine() {
  const [reqs, books] = await Promise.all([
    must(sb.from("requests").select(REQ_COLS).eq("customer_id", user.id).order("created_at", { ascending: false }), "load my requests"),
    must(sb.from("bookings").select("*").eq("customer_id", user.id).order("created_at", { ascending: false }), "load my bookings")
  ]);
  if (scr !== "mine") return;
  reqs.forEach((r) => upsert(db.requests, normReq(r)));
  books.forEach((b) => upsert(db.bookings, normBooking(b)));
  if (books.some((b) => !knows(b.provider_id))) await loadProfiles();
  const box = $("mineList"); box.innerHTML = "";
  const mine = reqs.map(normReq);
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
async function renderOffers() {
  const rid = curReq;
  if (!rid) return go("home", true);
  const rows = await must(sb.from("offers").select("*").eq("request_id", rid), "load offers");
  if (scr !== "offers" || curReq !== rid) return;
  db.offers = db.offers.filter((o) => o.rid !== rid).concat(rows.map(normOffer));
  if (rows.some((o) => !knows(o.provider_id))) await loadProfiles();
  const shown = db.offers.filter((o) => o.rid === rid).sort((a, b) => score(usr(b.pid)) - score(usr(a.pid)));
  const waiting = Date.now() - offerStart < 4000;
  $("offerStatus").textContent = !shown.length ? "Looking for providers near you…" : waiting ? "More offers are coming in…" : `${shown.length} offer${shown.length > 1 ? "s" : ""}. Tap one to book. More may still arrive.`;
  if (shown.length === lastOffers) return;
  lastOffers = shown.length;
  $("quotes").innerHTML = "";
  shown.forEach((o, i) => {
    const p = usr(o.pid), card = el("div", "card" + (i === 0 ? " best" : "")), top = el("div", "top"), name = el("div");
    const strong = el("strong", "", p.name);
    if (i === 0) strong.append(el("span", "badge", "Best match"));
    name.append(strong, ratingEl(p), el("div", "meta", `${o.eta} min away`));
    const who = el("div", "who-row"); who.append(avatar(p), name);
    top.append(who, el("div", "price", rs(o.price)));
    const btn = el("button", "btn", "Choose " + p.name.split(" ")[0]);
    btn.addEventListener("click", () => {
      selected = o;
      $("chosen").textContent = `${p.name} · ${rs(o.price)}`;
      go("book");
    });
    card.append(top);
    if (o.work) card.append(el("div", "meta", `Work ${rs(o.work)} + visit ${rs(o.visit)} + materials ${rs(o.mat)}`));
    card.append(reviewOf(p), btn); $("quotes").append(card);
  });
}

// ===== Customer: book and pay =====
for (let i = 0; i < 4; i++) {
  const d = new Date(Date.now() + i * 864e5);
  const b = el("button", "chip" + (i ? "" : " on"), i ? d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "Today");
  b.dataset.day = d.toDateString();
  $("days").append(b);
}
$("days").addEventListener("click", (e) => e.target.dataset.day && pick($("days"), "day", e.target.dataset.day));
$("slots").addEventListener("click", (e) => e.target.dataset.slot && pick($("slots"), "slot", e.target.dataset.slot));

$("pays").addEventListener("click", (e) => e.target.dataset.pay && pick($("pays"), "pay", e.target.dataset.pay));
$("payButton").addEventListener("click", () => {
  withBusy($("payButton"), "Booking…", async () => {
    if (!selected) return toast("Please choose a provider first.");
    const day = $("days").querySelector(".on"), slot = $("slots").querySelector(".on").dataset.slot, method = $("pays").querySelector(".on").dataset.pay;
    const id = await call("app_book", { p_token: token, p_offer_id: selected.id, p_day_label: day.textContent, p_day_key: day.dataset.day, p_slot: slot, p_method: method });
    console.log("[Supabase] booking saved", id);
    curBooking = id;
    trail = ["home", "mine", "track"];
    go("track", true);
    toast("Your booking is confirmed.");
  });
});

// ===== Tracking (customer and provider share this screen) =====
async function renderTrack() {
  const id = curBooking;
  if (!id) return go(homeOf(user.role), true);
  const [row, msgs] = await Promise.all([
    must(sb.from("bookings").select("*").eq("id", id).maybeSingle(), "load booking"),
    call("app_messages", { p_token: token, p_booking_id: id })
  ]);
  if (scr !== "track" || curBooking !== id) return;
  if (!row) return go(homeOf(user.role), true);
  const b = normBooking(row);
  upsert(db.bookings, b);
  if (!knows(b.cid) || !knows(b.pid)) await loadProfiles();
  const r = await ensureReq(b.rid);
  if (scr !== "track" || curBooking !== id) return;

  const isP = user.role === "provider", pv = usr(b.pid), cu = usr(b.cid);
  $("status").textContent = b.stage === 1 ? `On the way · about ${b.eta} min` : STAGES[b.stage];
  $("jobInfo").textContent = `${isP ? cu.name : pv.name} · ${b.day}, ${b.slot}` + (isP ? ` · ${r.address}` : "");
  $("bar").style.width = [10, 40, 70, 90, 100][b.stage] + "%";
  showMap($("map"), r.mapQ || "Pakistan");
  $("directions").href = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(r.mapQ || "Pakistan")}`;
  $("trackStep").classList.toggle("hidden", isP);
  $("chatTitle").textContent = isP ? "Message your customer" : "Message your provider";
  if (r.photo && $("jobPhoto").getAttribute("src") !== r.photo) $("jobPhoto").src = r.photo;
  $("payStatus").textContent = `${rs(b.price)} by ${b.method}, ${b.stage === 4 ? "paid" : "due"} directly to ${pv.name}`;
  const next = ["Start travelling", "I’ve arrived", "Mark work finished"][b.stage];
  $("stageButton").classList.toggle("hidden", !isP || !next);
  if (!$("stageButton").disabled) $("stageButton").textContent = next || "";
  $("completeButton").classList.toggle("hidden", isP);
  if (!$("completeButton").dataset.busy) $("completeButton").disabled = b.stage !== 3;
  $("doneHint").textContent = !isP && b.stage < 3 ? "You can confirm once the provider marks the work finished." : "";
  if (msgs.length !== lastChat) {
    lastChat = msgs.length;
    $("chat").innerHTML = "";
    msgs.forEach((m) => $("chat").append(el("p", m.sender_id === user.id ? "me" : "", m.body)));
    $("chat").scrollTop = 1e6;
  }
}
$("stageButton").addEventListener("click", () => {
  withBusy($("stageButton"), "Updating…", async () => {
    await call("app_advance_stage", { p_token: token, p_booking_id: curBooking });
    toast("Customer notified.");
  }).then(() => renderTrack()).catch((e) => fail(e, true)); // refresh the button label after it is enabled again
});
$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("message").value.trim(), id = curBooking;
  if (!text) return;
  withBusy($("chatForm").querySelector("button"), "Sending…", async () => {
    await call("app_send_message", { p_token: token, p_booking_id: id, p_body: text.slice(0, 300) });
    $("message").value = "";
    await renderTrack();
  });
});
$("completeButton").addEventListener("click", () => {
  const btn = $("completeButton");
  btn.dataset.busy = "1";
  withBusy(btn, "Saving…", async () => {
    await call("app_complete", { p_token: token, p_booking_id: curBooking });
    $("reviewForm").classList.remove("hidden"); $("thanks").classList.add("hidden");
    go("review");
  }).finally(() => { delete btn.dataset.busy; });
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
  withBusy($("reviewForm").querySelector(".btn"), "Saving review…", async () => {
    const given = stars;
    await call("app_submit_review", { p_token: token, p_booking_id: curBooking, p_stars: given, p_comment: $("comment").value.trim().slice(0, 200) });
    console.log("[Supabase] review saved");
    $("reviewForm").reset();
    $("reviewForm").classList.add("hidden");
    $("thanksText").textContent = `Thank you! You gave ${given} star${given > 1 ? "s" : ""}.`;
    $("thanks").classList.remove("hidden");
  });
});
$("again").addEventListener("click", () => { trail = ["home"]; go("home", true); });

// ===== Provider =====
const share = (b) => Math.round(b.price * 0.12);
const total = (list, f) => list.reduce((s, b) => s + f(b), 0);
function renderEarnings() {
  const box = $("earnings"); box.innerHTML = "";
  const done = db.bookings.filter((b) => b.pid === user.id && b.stage === 4), owed = done.filter((b) => !b.commPaid);
  const all = total(done, (b) => b.price), cut = total(done, share), due = total(owed, share);
  const card = el("div", "card");
  [["Collected from customers", all], ["HomeServe share (12%)", cut], ["You keep", all - cut], ["Share still to send", due]].forEach(([k, v]) => {
    const row = el("div", "row"); row.append(el("span", "", k), el("b", "", rs(v))); card.append(row);
  });
  if (due) {
    const btn = el("button", "btn", `I’ve sent ${rs(due)} to HomeServe`);
    btn.addEventListener("click", () => {
      withBusy(btn, "Saving…", async () => {
        await call("app_pay_commission", { p_token: token });
        toast("Commission recorded.");
        await renderJobs();
      });
    });
    card.append(btn);
  }
  box.append(el("h2", "", "Earnings and commission"), card);
}
async function renderJobs() {
  await refreshUser();
  const active = user.status === "active";
  const [openRows, offerRows, bookRows] = await Promise.all([
    active ? must(sb.from("requests").select(REQ_COLS + ",photo").eq("status", "open").eq("category", user.skill).order("created_at", { ascending: false }), "load open jobs") : [],
    must(sb.from("offers").select("*").eq("provider_id", user.id), "load my offers"),
    must(sb.from("bookings").select("*").eq("provider_id", user.id).order("created_at", { ascending: false }), "load my jobs")
  ]);
  if (scr !== "provider") return;
  db.openJobs = openRows.map(normReq);
  offerRows.forEach((o) => upsert(db.offers, normOffer(o)));
  bookRows.forEach((b) => upsert(db.bookings, normBooking(b)));
  if (bookRows.some((b) => !knows(b.customer_id))) await loadProfiles();
  if (scr !== "provider") return;

  const box = $("requests"), mine = $("myjobs");
  box.innerHTML = ""; mine.innerHTML = "";
  renderEarnings();
  if (user.status === "pending") { box.append(el("div", "card", "Your account is waiting for admin approval. You’ll see jobs here once you’re approved.")); return; }
  const open = db.openJobs;
  if (!open.length) box.append(el("p", "sub", "No new jobs right now."));
  open.forEach((r) => {
    const sent = db.offers.find((o) => o.rid === r.id && o.pid === user.id);
    const card = el("div", "card");
    card.append(el("strong", "", `${r.cat} · customer offers ${rs(r.price)}`), el("div", "meta", r.desc), el("div", "meta", "Address is shared once you’re booked."));
    const img = el("img", "jobphoto"); img.src = r.photo; img.alt = "Photo of the problem"; card.append(img);
    if (sent) card.append(el("div", "badge", `Offer sent: ${rs(sent.price)}`));
    else {
      const input = el("input"); input.type = "number"; input.min = r.price + 50; const extra = visitFee(user) + materials[r.cat]; input.value = r.price + extra; input.setAttribute("aria-label", "Your price in rupees");
      const send = el("button", "btn", "Send my price");
      send.addEventListener("click", () => {
        const price = Math.round(+input.value);
        if (!(price > r.price)) return toast(`Your price must be more than ${rs(r.price)}, to cover visit and materials.`);
        withBusy(send, "Sending…", async () => {
          await call("app_send_offer", { p_token: token, p_request_id: r.id, p_price: price });
          console.log("[Supabase] offer saved");
          toast(`Offer of ${rs(price)} sent`);
          await renderJobs();
        });
      });
      card.append(el("div", "meta", `Suggested: ${rs(r.price)} + visit ${rs(visitFee(user))} + materials ${rs(materials[r.cat])}`), input, send);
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
async function renderAdmin() {
  const [done, complaints, waiting] = await Promise.all([
    must(sb.from("bookings").select("*").eq("stage", 4), "load finished jobs"),
    call("app_admin_complaints", { p_token: token }),
    call("app_admin_pending", { p_token: token })
  ]);
  if (scr !== "admin") return;
  const finished = done.map(normBooking);
  $("jobs").textContent = finished.length;
  $("earned").textContent = rs(total(finished.filter((b) => b.commPaid), share));
  $("due").textContent = rs(total(finished.filter((b) => !b.commPaid), share));
  const cl = $("complaints");
  cl.innerHTML = "";
  if (!complaints.length) cl.append(el("p", "sub", "No complaints yet."));
  complaints.forEach((x) => { const card = el("div", "card"); card.append(el("strong", "", `${x.name} · ${x.phone}`), el("div", "meta", x.message)); cl.append(card); });
  $("pending").innerHTML = "";
  if (!waiting.length) return $("pending").append(el("p", "sub", "Nobody is waiting. New provider sign-ups appear here."));
  waiting.forEach((p) => {
    const card = el("div", "card");
    card.append(el("strong", "", `${p.name} · ${p.skill}`), el("div", "meta", "Phone: " + p.phone));
    const ok = el("button", "btn", "Approve"), no = el("button", "btn light", "Reject");
    const decide = (btn, status, label, text) => btn.addEventListener("click", () => {
      withBusy(btn, "Saving…", async () => {
        await call("app_admin_set_status", { p_token: token, p_provider_id: p.id, p_status: status });
        toast(`${p.name} ${text}`);
        await renderAdmin();
      });
    });
    decide(ok, "active", "Approve", "approved");
    decide(no, "rejected", "Reject", "rejected");
    card.append(ok, no); $("pending").append(card);
  });
}

// ===== Live refresh: new offers, status changes and messages show up by themselves =====
let polling = false;
setInterval(async () => {
  if (!user || polling || document.hidden) return;
  polling = true;
  try {
    if (scr === "track") await call("app_tick"); // lets the sample providers travel and finish on their own
    if (scr === "offers") await renderOffers();
    else if (scr === "track") await renderTrack();
    else if (scr === "admin") await renderAdmin();
    else if (scr === "provider" && document.activeElement.tagName !== "INPUT") await renderJobs();
  } catch (e) { fail(e, true); }
  finally { polling = false; }
}, 2000);

// ===== Complaints =====
$("complaintForm").addEventListener("submit", (e) => {
  e.preventDefault();
  withBusy($("complaintForm").querySelector("button"), "Sending…", async () => {
    try {
      await must(sb.from("complaints").insert({ name: $("cName").value.trim(), phone: $("cPhone").value.trim(), message: $("cText").value.trim() }), "send complaint");
      console.log("[Supabase] complaint saved");
      $("complaintForm").reset(); $("complaintForm").parentElement.open = false; toast("Complaint received.");
    } catch (err) {
      toast("Could not send. Please call the helpline.");
    }
  });
});

// ===== Start =====
(async () => {
  try { await Promise.all([loadProfiles(), loadReviews()]); }
  catch (e) { toast("Could not load data. Check your internet connection."); }
  renderTop();
  const s = readLS(SKEY);
  if (s && s.token && s.exp > Date.now()) {
    try {
      const u = await call("app_resume", { p_token: s.token });
      if (u) login(normUser(u), s.token, true);
      else localStorage.removeItem(SKEY);
    } catch (e) { console.error("Could not restore session", e); }
  }
})();
