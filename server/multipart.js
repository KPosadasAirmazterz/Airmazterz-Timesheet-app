import Busboy from "busboy";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

/**
 * One admin upload: a few short fields and a single file.
 * The file limit is one byte past the caller's cap so an exact-size file is kept
 * and anything larger is marked truncated.
 */
export function readMultipart(req, { maxFileBytes }) {
  return new Promise((resolve, reject) => {
    let busboy;
    try {
      busboy = Busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fileSize: maxFileBytes,
          fields: 16,
          fieldSize: 32 * 1024,
          parts: 17,
        },
      });
    } catch {
      reject(fail(400, "Invalid request."));
      return;
    }

    const fields = {};
    const pending = [];
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };

    busboy.on("field", (name, value) => {
      fields[name] = value;
    });
    busboy.on("file", (name, stream, info) => {
      const chunks = [];
      let truncated = false;
      pending.push(
        new Promise((done, failed) => {
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.on("limit", () => {
            truncated = true;
          });
          stream.on("end", () => {
            done({
              field: name,
              filename: info.filename,
              mimeType: info.mimeType,
              buffer: Buffer.concat(chunks),
              truncated,
            });
          });
          stream.on("error", failed);
        }),
      );
    });
    busboy.on("error", () => finish(fail(400, "Invalid request.")));
    busboy.on("finish", () => {
      Promise.all(pending)
        .then((files) => finish(null, { fields, files }))
        .catch(() => finish(fail(400, "Invalid request.")));
    });
    req.pipe(busboy);
  });
}
