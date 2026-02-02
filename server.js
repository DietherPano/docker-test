import express from "express";
import { WebSocketServer } from "ws";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const app = express();
const server = app.listen(3000, () => {
  console.log("✅ Server running on http://localhost:3000");
});

const wss = new WebSocketServer({ server });

const TMP_DIR = path.resolve("./tmp");
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR);

/* ===============================
   LANGUAGE CONFIG
=============================== */
const LANG_CONFIG = {
  python: {
    file: "main.py",
    image: "python:3.12-alpine",
    cmd: ["python3", "main.py"]
  },

  javascript: {
    file: "main.js",
    image: "node:20-alpine",
    cmd: ["node", "main.js"]
  },

  cpp: {
    file: "main.cpp",
    image: "gcc:13",
    // 🔥 FINAL FIX:
    // - TMPDIR redirected
    // - compile → /exec
    // - run → /exec
    cmd: [
      "sh",
      "-lc",
      "TMPDIR=/exec g++ /workspace/main.cpp -O2 -o /exec/main && /exec/main"
    ]
  }
};

/* ===============================
   ERROR NORMALIZER
=============================== */
function normalizeError(msg) {
  // 🔥 Force ALL Python tracebacks to show only main.py
  msg = msg.replace(
    /File\s+"[^"]*main\.py"/g,
    'File "main.py"'
  );

  // Shell-style errors (Codedex-like)
  if (/command not found|not found/i.test(msg)) {
    return "sh: line 1: command not found\n";
  }

//   // Permission / read-only FS
//   if (/permission denied|read-only file system/i.test(msg)) {
//     return "Operation not permitted\n";
//   }

  // Protect main.py deletion
  if (/rm:.*main\.py/i.test(msg)) {
    return "rm: cannot remove 'main.py': No such file or directory\n";
  }

  return msg;
}

wss.on("connection", (ws) => {
  let docker = null;
  let tempDir = null;
  let execDir = null;
  let started = false;
  let lang = null;

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());

    /* ===============================
       FIRST MESSAGE (START)
    =============================== */
    if (!started) {
      started = true;

      const { language, code } = msg;
      lang = LANG_CONFIG[language];

      if (!lang) {
        ws.send("❌ Unsupported language\n");
        ws.close();
        return;
      }

      // Per-session directories
      tempDir = path.join(TMP_DIR, crypto.randomUUID());
      execDir = path.join(tempDir, "exec");

      fs.mkdirSync(tempDir);
      fs.mkdirSync(execDir);

      // Write user code
      fs.writeFileSync(path.join(tempDir, lang.file), code);

      /* ===============================
         DOCKER ARGS
      =============================== */
      const dockerArgs = [
        "run", "--rm", "-i",
        "--network", "none",
        "--read-only",
        "--pids-limit", "64",
        "--memory", "256m",
        "--cpus", "0.5",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user", "1000:1000",

        // Workspace (READ-ONLY)
        "-v", `${tempDir}:/workspace:ro`,

        // Exec dir (WRITABLE)
        "-v", `${execDir}:/exec:rw`,

        "-w", "/workspace",
        lang.image,
        ...lang.cmd
      ];

      console.log("DOCKER CMD:", dockerArgs.join(" "));

      docker = spawn("docker", dockerArgs);

      docker.stdout.on("data", (d) => {
        ws.send(d.toString());
      });

      docker.stderr.on("data", (d) => {
        ws.send(normalizeError(d.toString(), lang.file));
      });

      docker.on("close", () => {
        ws.send("\n⏹ Program exited\n");
        ws.close();
      });

      return;
    }

    /* ===============================
       STDIN
    =============================== */
    if (docker && msg.stdin) {
      docker.stdin.write(msg.stdin + "\n");
    }
  });

  ws.on("close", () => {
    if (docker) docker.kill("SIGKILL");
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });
});
