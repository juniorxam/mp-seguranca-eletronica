import { del, list, put } from "@vercel/blob";
import { timingSafeEqual } from "node:crypto";

export const config = {
  api: { bodyParser: { sizeLimit: "4mb" } },
  maxDuration: 15,
};

const categories = new Set(["cameras", "cerca-eletrica", "portao-eletronico", "concertina", "interfones"]);
const prefixFor = (category) => `site-galeria/${category}/`;

function isAuthorized(req) {
  const expected = process.env.MP_ADMIN_PASSWORD || "";
  const header = req.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

function fail(res, status, error) {
  return res.status(status).json({ error });
}

function readCaption(pathname) {
  const filename = pathname.split("/").pop() || "";
  const parts = filename.split("~");
  if (parts.length < 3) return "";
  try { return Buffer.from(parts[1], "base64url").toString("utf8"); }
  catch { return ""; }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const category = String(req.query?.category || req.body?.category || "");
  if (!categories.has(category)) return fail(res, 400, "Página de serviço inválida.");

  if (req.method === "GET") {
    if (req.query?.check === "1") {
      if (!isAuthorized(req)) return fail(res, 401, "Senha incorreta. Tente novamente.");
      return res.status(200).json({ ok: true });
    }
    try {
      const result = await list({ prefix: prefixFor(category), limit: 500 });
      const photos = result.blobs
        .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime())
        .map((blob) => ({ url: blob.url, pathname: blob.pathname, caption: readCaption(blob.pathname), uploadedAt: blob.uploadedAt }));
      return res.status(200).json({ photos });
    } catch {
      return fail(res, 503, "A galeria está temporariamente indisponível.");
    }
  }

  if (req.method === "POST") {
    if (!isAuthorized(req)) return fail(res, 401, "Acesso não autorizado.");
    if (req.body?.action !== "upload") return fail(res, 400, "Ação inválida.");
    const data = String(req.body?.data || "");
    if (data.length > 3_100_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return fail(res, 413, "A imagem excede o limite permitido.");
    const image = Buffer.from(data, "base64");
    if (!image.length || image.length > 2_200_000) return fail(res, 413, "A imagem excede o limite de 2,2 MB.");
    if (image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) return fail(res, 415, "Envie uma imagem JPG válida.");
    const cleanName = String(req.body?.filename || "foto")
      .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "foto";
    const caption = String(req.body?.caption || cleanName.replace(/[-_]+/g, " ")).trim().slice(0, 100);
    const captionToken = Buffer.from(caption, "utf8").toString("base64url");
    const pathname = `${prefixFor(category)}${Date.now()}~${captionToken}~${cleanName}.jpg`;
    try {
      const blob = await put(pathname, image, { access: "public", addRandomSuffix: true, contentType: "image/jpeg" });
      return res.status(201).json({ url: blob.url, pathname: blob.pathname, caption });
    } catch {
      return fail(res, 503, "Não foi possível guardar a foto. Tente novamente.");
    }
  }

  if (req.method === "DELETE") {
    if (!isAuthorized(req)) return fail(res, 401, "Acesso não autorizado.");
    const url = String(req.body?.url || "");
    try {
      const result = await list({ prefix: prefixFor(category), limit: 500 });
      const blob = result.blobs.find((item) => item.url === url && item.pathname.startsWith(prefixFor(category)));
      if (!blob) return fail(res, 404, "Foto não encontrada nesta página.");
      await del(blob.url);
      return res.status(200).json({ ok: true });
    } catch {
      return fail(res, 503, "Não foi possível remover a foto. Tente novamente.");
    }
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return fail(res, 405, "Método não permitido.");
}