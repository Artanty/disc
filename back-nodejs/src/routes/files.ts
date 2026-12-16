import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { promisify } from 'node:util';
import type { Application, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { apiKeyOf, forbidUnlessOwner, isAdminRequest, requireApiKey } from '../auth.js';
import type { AppContext } from '../context.js';
import type { FileRow } from '../db.js';
import { asyncHandler, HttpError } from '../errors.js';
import { contentDisposition, normalizePath, optionalEnum, queryInt, queryString } from '../http.js';
import { API_KEY_AUTH, FILE_EXAMPLE } from '../openapiExamples.js';
import { route } from '../openapi.js';
import { getDiscOrThrow, discRefOf, noteProviderFailure, providerFor } from '../services/discs.js';
import { createHashingStream, fileJson, getFileOrThrow, pickDisc, sanitizeFilename } from '../services/files.js';
import { bumpDiscUsedBytes } from '../store/discs.js';
import { logEvent } from '../store/events.js';
import { insertFile, listFiles, softDeleteFile } from '../store/files.js';

const pump = promisify(pipeline);
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const VISIBILITIES = ['private', 'public'] as const;
const STATUSES = ['uploading', 'active', 'deleted', 'failed', 'all'] as const;

/** Types a browser may render from our origin. SVG is left out on purpose — it can carry script. */
const INLINE_TYPES = [/^image\/(?!svg)/, /^audio\//, /^video\//, /^font\//, /^text\/plain$/, /^application\/pdf$/];

const FILE_NOT_FOUND = { error: 'file_not_found', message: 'No file has that id.' };

export function createUploadMiddleware(ctx: AppContext): RequestHandler {
  const upload = multer({
    dest: ctx.tmpDir,
    limits: { fileSize: ctx.config.uploadMaxBytes, files: 1, fields: 20 },
    // multipart filenames are UTF-8 (RFC 7578); multer's default decodes them as latin1
    defParamCharset: 'utf8',
  });
  return upload.single('file');
}

/** Stream a stored file from its provider straight to the client — nothing is written to disk here. */
async function sendStored(ctx: AppContext, req: Request, res: Response, file: FileRow): Promise<void> {
  const disc = await getDiscOrThrow(ctx, file.disc_id);
  try {
    const provider = providerFor(ctx, disc.disc_type);
    const opened = await provider.openRead(discRefOf(ctx, disc), file.remote_file_id);
    const type = opened.mimeType ?? file.mime_type ?? 'application/octet-stream';
    const inline = (req.query.inline === '1' || req.query.inline === 'true') && INLINE_TYPES.some((re) => re.test(type));
    const size = opened.sizeBytes ?? Number(file.size_bytes);

    res.status(200);
    res.setHeader('Content-Type', type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', file.filename));
    res.setHeader('Cache-Control', file.visibility === 'public' ? 'public, max-age=3600' : 'private, no-store');
    if (size > 0) res.setHeader('Content-Length', String(size));

    let complete = false;
    opened.stream.once('end', () => { complete = true; });
    try {
      await pump(opened.stream, res);
    } catch (err) {
      // the client walked away mid-file: not our failure
      if ((err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
    }
    logEvent(ctx.pool, { discId: disc.id, fileId: file.id, action: 'download', ok: complete, message: file.filename });
  } catch (err) {
    await noteProviderFailure(ctx, disc.id, err);
    throw err;
  }
}

/** Registered before the API-key middleware: a public file is downloadable by anyone. */
export function registerPublicFileRoutes(app: Application, ctx: AppContext): void {
  route(app, 'get', '/files/:publicId/download', {
    summary: 'Download a file',
    description: 'A public file needs no key. A private file needs the API key of the host that stored it, '
      + 'or an admin token. ?inline=1 lets the browser render it (images, audio, video, pdf, text).',
    responses: { '200': 'the file bytes', '404': FILE_NOT_FOUND },
  }, asyncHandler(async (req, res, next) => {
    const file = await getFileOrThrow(ctx, req.params.publicId);
    res.locals.file = file;
    if (file.visibility !== 'public') return requireApiKey(ctx)(req, res, next);
    next();
  }), asyncHandler(async (req, res) => {
    const file = res.locals.file as FileRow;
    if (file.visibility !== 'public') forbidUnlessOwner(ctx, req, res, file);
    await sendStored(ctx, req, res, file);
  }));
}

/** Every route here sits behind the X-API-Key middleware app.ts places in front of them. */
export function registerFileRoutes(app: Application, ctx: AppContext): void {
  const prefix = ctx.config.apiPrefix;

  route(app, 'post', '/files', {
    summary: 'Upload a file',
    description: 'multipart/form-data with a `file` part. Optional text fields: discId (default: the active disc '
      + 'with the most room), path (logical folder, default "/"), visibility ("private" | "public"). '
      + 'The file is stamped with the host of the API key that sent it.',
    auth: API_KEY_AUTH,
    responses: {
      '201': { file: FILE_EXAMPLE },
      '507': { error: 'no_disc_available', message: 'No active storage account has room for this file.' },
    },
  }, createUploadMiddleware(ctx), asyncHandler(async (req, res) => {
    const uploaded = req.file;
    const tempPath = uploaded?.path;
    let discId: number | undefined;
    try {
      if (!uploaded) throw new HttpError(400, 'file_required', "Send the file as the multipart field 'file'.");
      const form = (req.body ?? {}) as Record<string, string | undefined>;
      const visibility = optionalEnum(form, 'visibility', VISIBILITIES) ?? 'private';
      const path = normalizePath(form.path);
      const apiKey = apiKeyOf(res);

      const chosen = form.discId ? Number(form.discId) : undefined;
      if (chosen !== undefined && (!Number.isInteger(chosen) || chosen <= 0)) {
        throw new HttpError(400, 'invalid_request', 'Field discId must be a positive integer.');
      }
      const disc = chosen
        ? await getDiscOrThrow(ctx, chosen)
        : await pickDisc(ctx.pool, ctx.providers.types(), uploaded.size);
      if (!disc) throw new HttpError(507, 'no_disc_available', 'No active storage account has room for this file.');
      discId = disc.id;
      if (disc.status === 'disabled') throw new HttpError(409, 'disc_disabled', `Disc #${disc.id} is disabled.`);

      const provider = providerFor(ctx, disc.disc_type);
      const discRef = discRefOf(ctx, disc);
      const filename = sanitizeFilename(uploaded.originalname || 'file');
      const hasher = createHashingStream();
      // a read error surfaces through the body stream the provider is consuming
      pipeline(createReadStream(uploaded.path), hasher.stream, () => {});

      const stored = await provider.upload(discRef, {
        folderId: disc.root_folder_id,
        filename,
        mimeType: uploaded.mimetype || 'application/octet-stream',
        body: hasher.stream,
        sizeBytes: uploaded.size,
      });

      let row: FileRow;
      try {
        row = await insertFile(ctx.pool, {
          discId: disc.id,
          remoteFileId: stored.remoteFileId,
          filename,
          path,
          host: apiKey.host,
          mimeType: stored.mimeType ?? (uploaded.mimetype || null),
          sizeBytes: Number(stored.sizeBytes ?? uploaded.size),
          sha256: hasher.digestHex(),
          visibility,
        });
      } catch (err) {
        // the provider now holds bytes nobody tracks — take them back
        await provider.remove(discRef, stored.remoteFileId).catch(() => {});
        throw err;
      }
      await bumpDiscUsedBytes(ctx.pool, disc.id, Number(row.size_bytes));
      logEvent(ctx.pool, { discId: disc.id, fileId: row.id, apiKeyId: apiKey.id, action: 'upload', ok: true, message: row.filename });
      res.status(201).json({ file: fileJson(row, prefix) });
    } catch (err) {
      if (discId !== undefined) await noteProviderFailure(ctx, discId, err);
      throw err;
    } finally {
      if (tempPath) await rm(tempPath, { force: true }).catch(() => {});
    }
  }));

  route(app, 'get', '/files', {
    summary: 'List files',
    description: 'A key sees the files of its own host; an admin may pass ?host= to list another. '
      + 'Deleted files are hidden unless ?status=deleted or ?status=all. ?path=/a/b lists one folder; '
      + 'add ?recursive=1 for everything beneath it.',
    auth: API_KEY_AUTH,
    responses: { '200': { files: [FILE_EXAMPLE], total: 1, limit: 50, offset: 0 } },
  }, asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(queryInt(req.query, 'limit') ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(queryInt(req.query, 'offset') ?? 0, 0);
    const requestedPath = queryString(req.query, 'path');
    const page = await listFiles(ctx.pool, {
      discId: queryInt(req.query, 'discId'),
      host: isAdminRequest(ctx, req) ? queryString(req.query, 'host') : apiKeyOf(res).host,
      path: requestedPath === undefined ? undefined : normalizePath(requestedPath),
      recursive: req.query.recursive === '1' || req.query.recursive === 'true',
      status: optionalEnum(req.query, 'status', STATUSES),
      visibility: optionalEnum(req.query, 'visibility', VISIBILITIES),
      limit,
      offset,
    });
    res.json({
      files: page.files.map((row) => fileJson(row, prefix)),
      total: page.total,
      limit,
      offset,
    });
  }));

  route(app, 'get', '/files/:publicId', {
    summary: "One file's metadata",
    auth: API_KEY_AUTH,
    responses: { '200': { file: FILE_EXAMPLE }, '404': FILE_NOT_FOUND },
  }, asyncHandler(async (req, res) => {
    const file = await getFileOrThrow(ctx, req.params.publicId);
    if (file.visibility !== 'public') forbidUnlessOwner(ctx, req, res, file);
    res.json({ file: fileJson(file, prefix) });
  }));

  route(app, 'delete', '/files/:publicId', {
    summary: 'Delete a file',
    description: 'Removes it from the storage account and marks the row deleted.',
    auth: API_KEY_AUTH,
    responses: { '200': { deleted: true, publicId: '3f1c9a52-6d3e-4a71-9d0b-2f6f5f0f6a11' }, '404': FILE_NOT_FOUND },
  }, asyncHandler(async (req, res) => {
    const file = await getFileOrThrow(ctx, req.params.publicId);
    forbidUnlessOwner(ctx, req, res, file);
    const disc = await getDiscOrThrow(ctx, file.disc_id);
    try {
      const provider = providerFor(ctx, disc.disc_type);
      await provider.remove(discRefOf(ctx, disc), file.remote_file_id);
    } catch (err) {
      await noteProviderFailure(ctx, disc.id, err);
      throw err;
    }
    await softDeleteFile(ctx.pool, file.id);
    await bumpDiscUsedBytes(ctx.pool, disc.id, -Number(file.size_bytes));
    logEvent(ctx.pool, { discId: disc.id, fileId: file.id, action: 'delete', ok: true, message: file.filename });
    res.json({ deleted: true, publicId: file.public_id });
  }));
}
