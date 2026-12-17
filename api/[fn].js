// Versi QiosPay. Isi file ini untuk dibuat di GitHub dengan nama: api/[fn].js
const crypto = require("crypto");

// HARGA RESMI (server yang menentukan, bukan halaman web). Urutan paket harus sama dengan index.html
const PRODUCTS = {
  am: {
    name: "AM PREMIUM",
    packs: [
      ["1 tahun sharing", 15000],
      ["1 tahun private", 20000],
    ],
  },
  wk: {
    name: "WINK VIP",
    packs: [
      ["7 hari", 9000],
      ["14 hari", 17000],
      ["28 hari", 35000],
    ],
  },
  cc: {
    name: "CAPCUT PRO",
    packs: [
      ["7 hari", 17000],
      ["1 bulan sharing", 30000],
      ["1 bulan private", 50000],
    ],
  },
  cv: {
    name: "CANVA",
    packs: [
      ["Edu lifetime", 10000],
      ["30 hari", 10000],
      ["3 bulan head", 15000],
    ],
  },
};
const E = process.env;
async function sb(path, opt = {}) {
  const r = await fetch(E.SUPABASE_URL + "/rest/v1/" + path, {
    ...opt,
    headers: {
      apikey: E.SUPABASE_SERVICE_KEY,
      Authorization: "Bearer " + E.SUPABASE_SERVICE_KEY,
      "Content-Type": "application/json",
      ...(opt.headers || {}),
    },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(t);
  return t ? JSON.parse(t) : null;
}
const QIOS = "https://my.qiospay.com/v1";
const U = (req) => new URL(req.url, "http://x");

const H = {
  async products(req, res) {
    const rows = await sb("stock?select=product,pack&status=eq.available");
    const c = {};
    rows.forEach((r) => {
      const k = r.product + "_" + r.pack;
      c[k] = (c[k] || 0) + 1;
    });
    res.setHeader("Cache-Control", "no-store");
    res.json(
      Object.keys(PRODUCTS).map((id) => ({
        id,
        packs: PRODUCTS[id].packs.map((k, j) => ({
          price: k[1],
          stock: c[id + "_" + j] || 0,
        })),
      }))
    );
  },

  async checkout(req, res, b) {
    if (req.method !== "POST") return res.status(405).end();
    const p = PRODUCTS[b.product];
    const k = p && Number.isInteger(b.pack) ? p.packs[b.pack] : null;
    if (!k) return res.status(400).json({ error: "Produk tidak valid" });
    const st = await sb(
      "stock?select=id&product=eq." +
        b.product +
        "&pack=eq." +
        b.pack +
        "&status=eq.available&limit=1"
    );
    if (!st.length) return res.status(409).json({ error: "Stok habis" });
    const invoice =
      "SKUY-" + Date.now().toString(36) + crypto.randomBytes(8).toString("hex");
    const amount = k[1];
    const wa = String(b.contact || "")
      .replace(/\D/g, "")
      .replace(/^0/, "62");
    await sb("orders", {
      method: "POST",
      body: JSON.stringify({
        invoice,
        product: b.product,
        pack: b.pack,
        amount,
        contact: wa.slice(0, 30),
      }),
    });
    const payload = {
      order_id: invoice,
      amount,
      keterangan: (p.name + " " + k[0]).slice(0, 100),
      callback_url: E.SITE_URL + "/api/notify",
      redirect_url: E.SITE_URL + "/?inv=" + invoice,
      expired_menit: 30,
      metadata: { inv: invoice },
    };
    if (/^628\d{7,12}$/.test(wa)) payload.whatsapp_buyer = wa;
    const r = await fetch(QIOS + "/invoices", {
      method: "POST",
      headers: {
        "x-api-key": E.QIOSPAY_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    const url = j.data && j.data.pay_url;
    if (!r.ok || !url) {
      console.error("QiosPay error", r.status, JSON.stringify(j));
      return res.status(502).json({ error: "Gagal membuat pembayaran" });
    }
    res.json({ url, invoice });
  },

  async order(req, res) {
    const inv = U(req).searchParams.get("inv") || "";
    const rows = await sb(
      "orders?select=product,pack,amount,status,account&invoice=eq." +
        encodeURIComponent(inv)
    );
    const o = rows[0];
    if (!o) return res.status(404).json({ error: "Tidak ditemukan" });
    const p = PRODUCTS[o.product];
    res.setHeader("Cache-Control", "no-store");
    res.json({
      name: p.name,
      pack: p.packs[o.pack][0],
      amount: o.amount,
      status: o.status,
      account: o.status === "paid" ? o.account : null,
    });
  },

  async notify(req, res, b, raw) {
    const m = /t=(\d+),\s*v1=([0-9a-fA-F]+)/.exec(
      String(req.headers["x-qiospay-signature"] || "")
    );
    if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 600)
      return res.status(401).end();
    const exp = crypto
      .createHmac("sha256", E.QIOSPAY_PRIVATE_KEY)
      .update(m[1] + "." + raw)
      .digest("hex");
    const a = Buffer.from(m[2].toLowerCase()),
      x = Buffer.from(exp);
    if (a.length !== x.length || !crypto.timingSafeEqual(a, x))
      return res.status(401).end();
    if (b.event === "invoice.paid" && b.data && b.data.id) {
      // Jangan percaya isi callback: ambil ulang tagihan langsung dari QiosPay
      const r = await fetch(
        QIOS + "/invoices/" + encodeURIComponent(b.data.id),
        { headers: { "x-api-key": E.QIOSPAY_API_KEY } }
      );
      if (!r.ok) return res.status(502).end();
      const j = await r.json().catch(() => ({}));
      const d = j.data;
      if (
        d &&
        d.status === "paid" &&
        d.ref_id &&
        (!E.QIOSPAY_MERCHANT_CODE ||
          d.merchant_code === E.QIOSPAY_MERCHANT_CODE)
      ) {
        const rows = await sb(
          "orders?select=amount&invoice=eq." + encodeURIComponent(d.ref_id)
        );
        if (rows.length && Number(d.amount) === rows[0].amount) {
          await sb("rpc/claim_stock", {
            method: "POST",
            body: JSON.stringify({ p_invoice: d.ref_id }),
          });
        }
      }
    }
    res.status(200).end();
  },

  async admin(req, res, b) {
    if (
      !E.ADMIN_PASSWORD ||
      req.headers["x-admin-password"] !== E.ADMIN_PASSWORD
    )
      return res.status(401).json({ error: "Password salah" });
    if (b.action === "add") {
      const p = PRODUCTS[b.product];
      if (!p || !Number.isInteger(b.pack) || !p.packs[b.pack])
        return res.status(400).json({ error: "Produk tidak valid" });
      const rows = String(b.lines || "")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((data) => ({ product: b.product, pack: b.pack, data }));
      if (rows.length)
        await sb("stock", { method: "POST", body: JSON.stringify(rows) });
    }
    const stock = await sb("stock?select=product,pack&status=eq.available");
    const c = {};
    stock.forEach((r) => {
      const k = r.product + "_" + r.pack;
      c[k] = (c[k] || 0) + 1;
    });
    const orders = await sb(
      "orders?select=invoice,product,pack,amount,contact,status,created_at&order=created_at.desc&limit=30"
    );
    res.json({ products: PRODUCTS, stock: c, orders });
  },
};

module.exports = async (req, res) => {
  const fn = U(req).pathname.split("/").pop();
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString();
  let b = {};
  try {
    b = raw ? JSON.parse(raw) : {};
  } catch (e) {}
  if (!Object.prototype.hasOwnProperty.call(H, fn))
    return res.status(404).end();
  try {
    await H[fn](req, res, b, raw);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Terjadi kesalahan" });
  }
};
module.exports.config = { api: { bodyParser: false } };
