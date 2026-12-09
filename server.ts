import 'dotenv/config';
import express from "express";
import cors from "cors";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import fs from 'fs';
import { initializeApp } from 'firebase/app';
import { getFirestore, type Firestore, doc, setDoc, getDoc, serverTimestamp, collection, query, where, limit, getDocs, updateDoc, addDoc, runTransaction } from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let rawConfig: Record<string, any> = {};
try {
  const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')) || {};
  }
} catch (err) {
  console.warn('Could not read firebase-applet-config.json:', err);
}

const config = {
  apiKey: process.env.VITE_FIREBASE_API_KEY || rawConfig.apiKey,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || rawConfig.authDomain,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID || rawConfig.projectId,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || rawConfig.storageBucket,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || rawConfig.messagingSenderId,
  appId: process.env.VITE_FIREBASE_APP_ID || rawConfig.appId,
  firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || rawConfig.firestoreDatabaseId || '(default)',
};

let dbInstance: Firestore | null = null;
if (config.projectId) {
  const firebaseApp = initializeApp(config);
  dbInstance = getFirestore(firebaseApp, config.firestoreDatabaseId);
} else {
  console.warn('Firebase configuration missing (firebase-applet-config.json not found or empty). Starting server with Firestore routes disabled.');
}
const db = dbInstance as unknown as Firestore;

// Short-lived in-memory caches to shield Firestore from repeated webhook retries
const MISSING_ENTITY_TTL_MS = 10 * 60 * 1000;
const USER_CACHE_TTL_MS = 15 * 60 * 1000;
const DIVISION_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

const missingThreadCache = new Map<string, number>();
const missingParentCache = new Map<string, number>();
const userLookupCache = new Map<string, { value: { id: string; name?: string; email?: string; [key: string]: any } | null; expiresAt: number }>();
const divisionCache = new Map<string, { value: string; expiresAt: number }>();

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

async function startServer() {
  const app = express();
  const PORT = 3000;
  
  app.use(cors({ origin: true }));
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Webhook endpoint to receive emails from Google Apps Script
  app.post(["/api/webhooks/email-task", "/IC_System/api/webhooks/email-task"], async (req, res) => {
    try {
      if (!dbInstance) {
        return res.status(503).json({ success: false, error: "Firebase configuration is missing on the server." });
      }
      const { secret, action, taskData } = req.body;
      
      if (secret !== "SIRCLO_INVENTORY_SECRET_TASK") {
        return res.status(403).json({ error: "Unauthorized" });
      }

      const requestedAction = String(action || taskData?.action || "create").trim().toLowerCase();

      const extractEmailAndName = (rawSender: unknown) => {
        const raw = String(rawSender || "").trim();
        if (!raw) return { email: "", rawEmail: "", displayName: "" };
        const angleMatch = raw.match(/<([^>]+)>/);
        const rawEmail = (angleMatch ? angleMatch[1] : raw).trim();
        const email = rawEmail.includes("@") ? rawEmail.toLowerCase() : "";
        let displayName = "";
        if (angleMatch) {
          displayName = raw.split("<")[0].replace(/['"]/g, "").trim();
        }
        if (!displayName && !raw.includes("@")) {
          displayName = raw.replace(/['"]/g, "").trim();
        }
        return { email, rawEmail, displayName };
      };

      const findRegisteredUserByEmail = async (
        rawEmailInput: string
      ): Promise<{ id: string; name?: string; email?: string; [key: string]: any } | null> => {
        const cleanLower = rawEmailInput.trim().toLowerCase();
        if (!cleanLower || !cleanLower.includes("@")) return null;

        const now = Date.now();
        const cached = userLookupCache.get(cleanLower);
        if (cached && cached.expiresAt > now) {
          return cached.value;
        }

        try {
          const directSnap = await getDoc(doc(db, "users", cleanLower));
          if (directSnap.exists() && directSnap.data()?.name) {
            const found = { id: directSnap.id, ...(directSnap.data() as Record<string, any>) };
            setBoundedCache(userLookupCache, cleanLower, { value: found, expiresAt: now + USER_CACHE_TTL_MS });
            return found;
          }

          const lowerQuery = query(collection(db, "users"), where("email", "==", cleanLower), limit(1));
          const lowerSnap = await getDocs(lowerQuery);
          if (!lowerSnap.empty && lowerSnap.docs[0].data()?.name) {
            const found = { id: lowerSnap.docs[0].id, ...(lowerSnap.docs[0].data() as Record<string, any>) };
            setBoundedCache(userLookupCache, cleanLower, { value: found, expiresAt: now + USER_CACHE_TTL_MS });
            return found;
          }

          const rawTrimmed = rawEmailInput.trim();
          if (rawTrimmed !== cleanLower) {
            const rawQuery = query(collection(db, "users"), where("email", "==", rawTrimmed), limit(1));
            const rawSnap = await getDocs(rawQuery);
            if (!rawSnap.empty && rawSnap.docs[0].data()?.name) {
              const found = { id: rawSnap.docs[0].id, ...(rawSnap.docs[0].data() as Record<string, any>) };
              setBoundedCache(userLookupCache, cleanLower, { value: found, expiresAt: now + USER_CACHE_TTL_MS });
              return found;
            }
          }

          setBoundedCache(userLookupCache, cleanLower, { value: null, expiresAt: now + USER_CACHE_TTL_MS });
        } catch (userLookupErr) {
          console.error("Error finding user by email:", userLookupErr);
        }
        return null;
      };

      if (requestedAction === "mark_done") {
        const threadId = String(
          req.body.email_thread_id ||
          req.body.thread_id ||
          req.body.threadId ||
          taskData?.email_thread_id ||
          taskData?.thread_id ||
          taskData?.threadId ||
          ""
        ).trim();

        const doneByRaw =
          req.body.done_by_email ||
          req.body.doneByEmail ||
          req.body.done_by ||
          req.body.sender ||
          taskData?.done_by_email ||
          taskData?.done_by ||
          taskData?.from ||
          "";

        const rawDisplayId = String(
          req.body.display_id ||
          req.body.displayId ||
          taskData?.display_id ||
          ""
        ).trim().toUpperCase().replace(/^#/, "");
        const fallbackDisplayId = /^IC-\d+$/.test(rawDisplayId) ? rawDisplayId : "";

        if (!threadId && !fallbackDisplayId) {
          return res.status(400).json({ success: false, message: "email_thread_id wajib diisi untuk mark_done." });
        }

        const missingCacheKey = `${threadId}|${fallbackDisplayId}`;
        const cachedMissingUntil = missingThreadCache.get(missingCacheKey);
        if (cachedMissingUntil && cachedMissingUntil > Date.now()) {
          return res.status(200).json({
            success: false,
            code: "TASK_NOT_FOUND",
            cached: true,
            message: `Task dengan email_thread_id ${threadId || fallbackDisplayId} belum ditemukan di database.`
          });
        }

        let taskDoc: any = null;
        if (threadId) {
          const existingTaskQuery = query(
            collection(db, "tasks"),
            where("email_thread_id", "==", threadId),
            limit(1)
          );
          const existingTaskSnap = await getDocs(existingTaskQuery);
          if (!existingTaskSnap.empty) {
            taskDoc = existingTaskSnap.docs[0];
          }
        }

        if (!taskDoc && fallbackDisplayId) {
          const byDisplayIdQuery = query(
            collection(db, "tasks"),
            where("display_id", "==", fallbackDisplayId),
            limit(1)
          );
          const byDisplayIdSnap = await getDocs(byDisplayIdQuery);
          if (!byDisplayIdSnap.empty) {
            taskDoc = byDisplayIdSnap.docs[0];
          }
        }

        if (!taskDoc) {
          setBoundedCache(missingThreadCache, missingCacheKey, Date.now() + MISSING_ENTITY_TTL_MS);
          return res.status(200).json({
            success: false,
            code: "TASK_NOT_FOUND",
            message: `Task dengan email_thread_id ${threadId}${fallbackDisplayId ? ` / ${fallbackDisplayId}` : ""} belum ditemukan di database.`
          });
        }

        missingThreadCache.delete(missingCacheKey);
        const existingTask = taskDoc.data();
        const currentStatus = String(existingTask.status || "TODO").toUpperCase();
        const currentAssignee = String(existingTask.assignee || "").trim();

        // Exclude CLOSED tasks from automatic #Done# status update
        if (currentStatus === "CLOSED") {
          return res.status(200).json({
            success: true,
            id: taskDoc.id,
            display_id: existingTask.display_id || "",
            status: currentStatus,
            assignee: currentAssignee,
            updated_status: false,
            updated_assignee: false,
            skipped_closed: true,
            matched_user: null,
            message: "Task sudah berstatus CLOSED sehingga dikecualikan dari #Done#."
          });
        }

        // Skip user lookup when task is already DONE and assigned
        if (currentStatus === "DONE" && currentAssignee) {
          return res.status(200).json({
            success: true,
            id: taskDoc.id,
            display_id: existingTask.display_id || "",
            status: currentStatus,
            assignee: currentAssignee,
            updated_status: false,
            updated_assignee: false,
            matched_user: null,
            message: "Task sudah berstatus DONE."
          });
        }

        const { email: doneEmail, rawEmail: doneRawEmail, displayName: doneDisplayName } = extractEmailAndName(doneByRaw);
        const matchedUser = doneEmail ? await findRegisteredUserByEmail(doneRawEmail || doneEmail) : null;
        const matchedUserName = matchedUser?.name ? String(matchedUser.name).trim() : "";

        const updates: Record<string, any> = {};
        const logDetails: string[] = [];

        if (currentStatus !== "DONE") {
          updates.status = "DONE";
          logDetails.push(`Status changed from '${currentStatus}' to 'DONE' via email (#Done#)`);
        }

        if (!currentAssignee && matchedUserName) {
          updates.assignee = matchedUserName;
          logDetails.push(`Assignee auto-assigned to '${matchedUserName}' (${doneEmail})`);
        } else if (!currentAssignee && !matchedUserName) {
          logDetails.push(
            `Assignee tetap kosong (${doneEmail || doneDisplayName || "pengirim"} belum terdaftar di Users)`
          );
        }

        if (updates.status || updates.assignee) {
          updates.updated_at = serverTimestamp();
          await updateDoc(doc(db, "tasks", taskDoc.id), updates);

          try {
            await addDoc(collection(db, "activity_log"), {
              task_id: taskDoc.id,
              user: matchedUserName || doneDisplayName || doneEmail || "Email User",
              action: "Updated task via Email",
              details: logDetails.join("\n"),
              created_at: serverTimestamp()
            });
          } catch (logError) {
            console.error("Error creating activity log for #Done#:", logError);
          }
        }

        return res.status(200).json({
          success: true,
          id: taskDoc.id,
          display_id: existingTask.display_id || "",
          status: updates.status || currentStatus,
          assignee: updates.assignee || currentAssignee,
          updated_status: Boolean(updates.status),
          updated_assignee: Boolean(updates.assignee),
          matched_user: matchedUserName || null,
          message:
            updates.status || updates.assignee
              ? "Task berhasil diperbarui melalui #Done#."
              : "Task sudah berstatus DONE."
        });
      }

      if (!taskData) {
        return res.status(400).json({ error: "No taskData provided" });
      }

      const resolveAuthorName = async (): Promise<string> => {
        let resolved = taskData.authorName || taskData.authorId || taskData.requestor || "Unknown";
        try {
          const rawAuthor = String(taskData.authorId || taskData.authorName || taskData.requestor || "");
          const { email, rawEmail, displayName } = extractEmailAndName(rawAuthor);
          if (email) {
            const matched = await findRegisteredUserByEmail(rawEmail || email);
            if (matched?.name) {
              return String(matched.name).trim();
            }
          }
          if (displayName) {
            resolved = displayName;
          }
        } catch (e) {
          console.error("Error finding user for authorName", e);
        }
        return resolved;
      };

      const debugInfo: any = { 
        received_parent_id: taskData.parent_task_id, 
        parent_id_type: typeof taskData.parent_task_id 
      };

      if (taskData.parent_task_id) {
        const parentId = String(taskData.parent_task_id).trim().toUpperCase();
        debugInfo.parsed_parent_id = parentId;

        const cachedMissingParentUntil = missingParentCache.get(parentId);
        if (cachedMissingParentUntil && cachedMissingParentUntil > Date.now()) {
          return res.status(200).json({
            success: false,
            code: "PARENT_NOT_FOUND",
            cached: true,
            message: `Gagal: Parent task ${parentId} tidak ditemukan di database. Pastikan ID Task sudah benar.`,
            debug: debugInfo
          });
        }
        
        try {
          const parentTasksQuery = query(collection(db, "tasks"), where("display_id", "==", parentId), limit(1));
          const parentTasks = await getDocs(parentTasksQuery);
          debugInfo.is_parent_empty = parentTasks.empty;
          
          if (!parentTasks.empty) {
            const parentDoc = parentTasks.docs[0];
            const parentData = parentDoc.data();
            const existingSubtasks = parentData.subtasks || [];
            
            const isDuplicate = existingSubtasks.some((st: any) => st.title === taskData.title);
            
            if (!isDuplicate) {
              const authorName = await resolveAuthorName();
              const newSubtask = {
                id: Math.random().toString(36).substr(2, 9),
                title: taskData.title,
                completed: false,
                due_date: taskData.due_date || ''
              };
              
              await updateDoc(doc(db, "tasks", parentDoc.id), {
                subtasks: [...existingSubtasks, newSubtask],
                updated_at: serverTimestamp()
              });

              try {
                await addDoc(collection(db, "activity_log"), {
                  task_id: parentDoc.id,
                  user: authorName,
                  action: "Added Subtask via Email",
                  details: `Title: ${newSubtask.title}`,
                  created_at: serverTimestamp()
                });
              } catch (logError) {
                console.error("Error creating activity log for subtask:", logError);
              }
            }
            missingParentCache.delete(parentId);
            return res.status(200).json({ success: true, message: "Added as subtask", id: parentDoc.id, debug: debugInfo });
          } else {
            setBoundedCache(missingParentCache, parentId, Date.now() + MISSING_ENTITY_TTL_MS);
            return res.status(200).json({ 
              success: false,
              code: "PARENT_NOT_FOUND",
              message: `Gagal: Parent task ${parentId} tidak ditemukan di database. Pastikan ID Task sudah benar.`,
              debug: debugInfo
            });
          }
        } catch (dbError: any) {
          return res.status(200).json({ 
              success: false, 
              message: `Error querying database for parent ${parentId}: ${dbError.message}`,
              debug: debugInfo
            });
        }
      }

      const normalizeEmailList = (raw: unknown): string => {
        if (!raw) return "";
        const items = Array.isArray(raw)
          ? raw.map(v => String(v || ""))
          : String(raw).split(/[,;]+/);
        const seen = new Set<string>();
        const cleaned: string[] = [];
        for (const item of items) {
          const trimmed = item.trim();
          if (!trimmed) continue;
          const match = trimmed.match(/<([^>]+)>/);
          const addr = (match ? match[1] : trimmed).trim().toLowerCase();
          if (!addr || seen.has(addr)) continue;
          seen.add(addr);
          cleaned.push(trimmed);
        }
        return cleaned.join(", ");
      };

      const normalizedThreadId = String(taskData.email_thread_id || taskData.thread_id || taskData.threadId || "").trim();
      const normalizedMessageId = String(taskData.email_message_id || taskData.message_id || taskData.messageId || "").trim();
      const normalizedEmailSubject = String(taskData.email_subject || taskData.subject || (normalizedThreadId ? taskData.title : "") || "").trim();
      const normalizedEmailFrom = normalizeEmailList(taskData.email_from || taskData.from || (normalizedThreadId ? taskData.requestor : ""));
      const normalizedEmailTo = normalizeEmailList(taskData.email_to || taskData.to);
      const normalizedEmailCc = normalizeEmailList(taskData.email_cc || taskData.cc);

      if (normalizedThreadId) {
        const existingInfoQuery = query(collection(db, "tasks"), where("email_thread_id", "==", normalizedThreadId), limit(1));
        const existingInfo = await getDocs(existingInfoQuery);
        if (!existingInfo.empty) {
          missingThreadCache.delete(normalizedThreadId);
          return res.status(200).json({ success: true, message: "Task already created for this email thread.", id: existingInfo.docs[0].id });
        }
      }

      let division = "";
      const reqKey = String(taskData.requestor || "").trim();
      if (reqKey) {
        const cachedDiv = divisionCache.get(reqKey);
        if (cachedDiv && cachedDiv.expiresAt > Date.now()) {
          division = cachedDiv.value;
        } else {
          const pastTasksQuery = query(collection(db, "tasks"), where("requestor", "==", reqKey), where("division", "!=", ""), limit(1));
          const pastTasks = await getDocs(pastTasksQuery);
          if (!pastTasks.empty && pastTasks.docs[0].data().division) {
            division = String(pastTasks.docs[0].data().division);
          }
          setBoundedCache(divisionCache, reqKey, { value: division, expiresAt: Date.now() + DIVISION_CACHE_TTL_MS });
        }
      }

      const authorName = await resolveAuthorName();

      const metadataRef = doc(db, 'metadata', 'taskSequence');
      const newDisplayId = await runTransaction(db, async (transaction) => {
        const metadataDoc = await transaction.get(metadataRef);
        let currentMax = 0;
        if (metadataDoc.exists() && metadataDoc.data()?.lastNumber) {
          currentMax = metadataDoc.data()?.lastNumber;
        }
        const nextNum = currentMax + 1;
        transaction.set(metadataRef, { lastNumber: nextNum }, { merge: true });
        return `IC-${String(nextNum).padStart(5, '0')}`;
      });

      const hasEmailOrigin = Boolean(
        normalizedThreadId ||
        normalizedMessageId ||
        normalizedEmailSubject ||
        normalizedEmailFrom ||
        normalizedEmailTo ||
        normalizedEmailCc
      );

      const sanitizeEmailTaskDescription = (rawDesc: unknown): string => {
        if (!rawDesc) return "";
        const str = String(rawDesc).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
        if (!str) return "";

        // Jika sudah HTML terformat (mis. dari parser GAS terbaru), bersihkan baris tag/reply nyasar bila ada
        if (/<(?:p|strong|em|br|ul|ol|li)\b/i.test(str)) {
          return str;
        }

        const lines = str.split("\n");
        const keptLines: string[] = [];
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].replace(/\u00a0|\u202f/g, " ").trim();
          if (!line) {
            if (keptLines.length > 0) keptLines.push("");
            continue;
          }
          if (/^[*_]*#(?:task|category|priority|subtask|parent_task|done)#/i.test(line)) break;
          if (/^>/.test(line) || /^--\s*$/.test(lines[i])) break;
          if (/^-{4,}\s*(?:Original Message|Forwarded message)\s*-{4,}/i.test(line)) break;
          if (/^(?:On|Pada)\s+.{3,160}(?:wrote|menulis)\s*:\s*$/i.test(line)) break;
          if (/^On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,\s+[A-Za-z]+\s+\d{1,2},\s+\d{4}\s+at\s+\d{1,2}:\d{2}/i.test(line)) break;
          if (/^On\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+(?:at\s+)?\d{1,2}[:.]\d{2}/i.test(line)) break;
          if (/^Pada\s+(?:Sen|Sel|Rab|Kam|Jum|Sab|Min)[a-z]*,\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+pukul\s+\d{1,2}[:.]\d{2}/i.test(line)) break;

          const nextLine = (lines[i + 1] || "").replace(/\u00a0|\u202f/g, " ").trim();
          if (nextLine && /^(?:On|Pada)\s+/i.test(line) && /(?:wrote|menulis)\s*:\s*$/i.test(nextLine)) break;

          const withoutInlineTag = line.replace(/\s*#(?:category|priority|subtask|parent_task|done)#.*$/i, "").trim();
          if (withoutInlineTag) keptLines.push(withoutInlineTag);
          if (withoutInlineTag !== line) break;
        }

        const joined = keptLines.join("\n").trim();
        if (!joined) return "";

        const escaped = joined
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");

        return escaped.replace(
          /(^|[\s([{"'“‘])\*(\S(?:[^*\n]*?\S)?)\*(?=$|[\s.,;:!?)\]}"'”’])/g,
          "$1<strong>$2</strong>"
        );
      };

      const sanitizedDescription = sanitizeEmailTaskDescription(taskData.description);

      const newTaskPayload: Record<string, any> = {
        ...taskData,
        description: sanitizedDescription,
        authorName: authorName,
        division: division,
        display_id: newDisplayId,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };

      if (hasEmailOrigin) {
        newTaskPayload.email_thread_id = normalizedThreadId;
        newTaskPayload.email_message_id = normalizedMessageId;
        newTaskPayload.email_subject = normalizedEmailSubject;
        newTaskPayload.email_from = normalizedEmailFrom;
        newTaskPayload.email_to = normalizedEmailTo;
        newTaskPayload.email_cc = normalizedEmailCc;
      }

      const result = await addDoc(collection(db, "tasks"), newTaskPayload);
      if (normalizedThreadId) missingThreadCache.delete(normalizedThreadId);
      missingParentCache.delete(newDisplayId.toUpperCase());

      try {
        await addDoc(collection(db, "activity_log"), {
          task_id: result.id,
          user: authorName,
          action: "Created task",
          details: `Title: ${taskData.title}`,
          created_at: serverTimestamp()
        });
      } catch (logError) {
        console.error("Error creating activity log:", logError);
      }

      return res.status(200).json({ success: true, id: result.id, is_new_task: true, debug: debugInfo });
    } catch (error) {
      console.error("Error creating task from webhook:", error);
      return res.status(500).json({ error: String(error) });
    }
  });

  // GAS proxy endpoint
  app.post(["/api/gas-proxy", "/IC_System/api/gas-proxy"], async (req, res) => {
    try {
      const gasUrl = "https://script.google.com/macros/s/AKfycbwlC8ARWAHK6CtkdtHeOpqDw6pIjEAV3jxTrtCabiTgX5kDqlcaPOiO9NCWVDQNvqOgsQ/exec";
      
      const payload = JSON.stringify(req.body);
      const response = await fetch(gasUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: payload,
        redirect: "follow"
      });

      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
         const json = await response.json();
         return res.status(response.status).json(json);
      } else {
         const text = await response.text();
         console.warn("GAS proxy returned non-JSON:", text.substring(0, 200)); // Log first 200 chars of HTML
         return res.status(500).json({ error: "Received non-JSON response from Google Apps Script", details: text.substring(0, 100) });
      }
    } catch (error: any) {
      console.warn("GAS proxy failed", error);
      return res.status(500).json({ error: error.message });
    }
  });

  app.post(["/api/upload-knowledge", "/IC_System/api/upload-knowledge"], async (req, res) => {
    try {
      if (!dbInstance) {
        return res.status(503).json({ error: "Firebase configuration is missing on the server." });
      }
      const { fileName, mimeType, base64 } = req.body;
      const gasUrl = "https://script.google.com/macros/s/AKfycbwlC8ARWAHK6CtkdtHeOpqDw6pIjEAV3jxTrtCabiTgX5kDqlcaPOiO9NCWVDQNvqOgsQ/exec";
      
      // Upload to Drive
      const uploadPayload = JSON.stringify({
        action: 'uploadKnowledgeFile',
        fileName,
        mimeType,
        base64
      });
      
      const uploadRes = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: uploadPayload
      });
      
      if (!uploadRes.ok) throw new Error("Failed to upload to Drive via GAS");
      const uploadData = await uploadRes.json();
      if (uploadData.status !== 'success') throw new Error(uploadData.message || "Unknown error during upload");

      // Now sync from Drive
      const syncPayload = JSON.stringify({
        action: 'getDriveFolderText',
        folderId: '1fmZcQre4WqR6o-K5mJVwTtTgjiNX8MlM'
      });
      const syncRes = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: syncPayload
      });
      if (!syncRes.ok) throw new Error("Failed to sync from Drive via GAS");
      const syncData = await syncRes.json();
      if (syncData.status === 'success') {
         await setDoc(doc(db, "globals", "drive_knowledge_base"), {
             data: syncData.data,
             updatedAt: serverTimestamp()
         }, { merge: true }); // use merge just in case
         res.json({ success: true, message: "File uploaded and synced successfully", count: syncData.data.length });
      } else {
         throw new Error(syncData.message || "Failed to sync");
      }
    } catch (e: any) {
      console.error("Upload Knowledge Error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  app.post(["/api/sync-drive", "/IC_System/api/sync-drive"], async (req, res) => {
    try {
      if (!dbInstance) {
        return res.status(503).json({ error: "Firebase configuration is missing on the server." });
      }
      const gasUrl = "https://script.google.com/macros/s/AKfycbwlC8ARWAHK6CtkdtHeOpqDw6pIjEAV3jxTrtCabiTgX5kDqlcaPOiO9NCWVDQNvqOgsQ/exec";
      const payload = JSON.stringify({
        action: 'getDriveFolderText',
        folderId: '1fmZcQre4WqR6o-K5mJVwTtTgjiNX8MlM'
      });
      
      const response = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      
      if (!response.ok) {
        throw new Error(`GAS returned ${response.status}`);
      }
      
      const resData = await response.json();
      if (resData.status === 'success') {
         await setDoc(doc(db, "globals", "drive_knowledge_base"), {
             data: resData.data,
             updatedAt: serverTimestamp()
         }, { merge: true });
         
         res.json({ success: true, count: resData.data.length });
      } else {
         res.status(500).json({ error: resData.message || 'Unknown GAS error' });
      }
    } catch (err: any) {
      console.error(err);
      res.status(500).json({ error: err.message });
    }
  });

  // Chat endpoint
  
  app.post(["/api/save-manual-knowledge", "/IC_System/api/save-manual-knowledge"], async (req, res) => {
    try {
       if (!dbInstance) {
         return res.status(503).json({ error: "Firebase configuration is missing on the server." });
       }
       const { text } = req.body;
       const docRef = doc(db, "globals", "drive_knowledge_base");
       const docSnap = await getDoc(docRef);
       let manualData = [];
       if (docSnap.exists()) {
          manualData = docSnap.data()?.manualData || [];
       }
       manualData.push({ fileName: "Manual Knowledge " + new Date().toLocaleString(), content: text });
       
       await setDoc(docRef, { manualData, updatedAt: serverTimestamp() }, { merge: true });
       res.json({ success: true });
    } catch (e: any) {
       res.status(500).json({ error: e.message });
    }
  });

  app.post(["/api/chat", "/IC_System/api/chat"], async (req, res) => {
    try {
      const { message, history, contextData, currentUser } = req.body;
      const kiloApiKey = process.env.KILO_API_KEY;

      let cTasks = contextData.tasks || [];
      let cJadwal = contextData.jadwal || [];
      let cKlaim = contextData.klaim || [];
      let cLinks = contextData.links || [];
      let cWarehouse = contextData.warehouse || [];
      let cDrive = contextData.driveData || [];

      // Fetch Drive Knowledge Base from Firestore
      if (dbInstance) {
        try {
          const driveDoc = await getDoc(doc(db, "globals", "drive_knowledge_base"));
          if (driveDoc.exists()) {
             const driveData = driveDoc.data()?.data || [];
             const manualData = driveDoc.data()?.manualData || [];
             cDrive = [...driveData, ...manualData];
          }
        } catch (err) {
          console.error("Failed to fetch drive data from firestore", err);
        }
      }

      if (kiloApiKey) {
         cTasks = cTasks.slice(-30);
         cJadwal = cJadwal.slice(-30);
         cKlaim = cKlaim.slice(-30);
         cLinks = cLinks.slice(-30);
         cWarehouse = cWarehouse.slice(-30);
         cDrive = cDrive.slice(-5);
      }

      const systemPrompt = `You are an AI Assistant for the IC System application.
The user's email is: ${currentUser}. You can address them by their first name if appropriate.
You have access to the following application data. Please use this data to answer user questions factually.

Here is the data, represented as JSON arrays:
- Tasks: ${JSON.stringify(cTasks)}
- Jadwal: ${JSON.stringify(cJadwal)}
- Klaim: ${JSON.stringify(cKlaim)}
- Links: ${JSON.stringify(cLinks)}
- Warehouse: ${JSON.stringify(cWarehouse)}
- Drive Documents: ${JSON.stringify(cDrive)}

If the user asks a question about schedules (jadwal) this month, look at the Jadwal data.
If asked about tasks, look at the Tasks data.
If the user asks about knowledge base or manual docs, check the Drive Documents.
Be concise and helpful. Format your response in Markdown.
IMPORTANT: If the user asks you to save something as knowledge (e.g., "jadikan ini knowledge", "simpan ini sebagai referensi"), you MUST extract the knowledge they want to save and output this exact tag anywhere in your response:
[SAVE_KNOWLEDGE]the knowledge text to save[/SAVE_KNOWLEDGE]
The system will detect this tag and save it to the knowledge base automatically.`;

      if (kiloApiKey) {
        const { default: OpenAI } = await import("openai");
        const openai = new OpenAI({
          apiKey: kiloApiKey,
          baseURL: "https://api.kilo.ai/api/gateway"
        });

        const messages: any[] = [
          { role: 'system', content: systemPrompt }
        ];

        if (history && history.length > 0) {
          history.forEach((m: any) => {
            messages.push({
              role: m.role === 'model' ? 'assistant' : 'user',
              content: m.text
            });
          });
        }

        messages.push({
          role: 'user',
          content: message
        });

        const stream = await openai.chat.completions.create({
          model: "openrouter/free", // Kilo API model: kilo-auto/free
          messages: messages,
          temperature: 0.2,
          stream: true,
        });

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Transfer-Encoding', 'chunked');

        for await (const chunk of stream) {
          const content = chunk.choices[0]?.delta?.content || "";
          if (content) {
             res.write(content);
          }
        }
        res.end();
        return;
      }
      
      const { GoogleGenAI } = await import('@google/genai');
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

      const chatOptions: any = {
        model: "gemini-2.5-flash",
        config: {
          systemInstruction: systemPrompt,
          temperature: 0.2
        }
      };

      if (history && history.length > 0) {
        chatOptions.history = history.map((m: any) => ({
          role: m.role === 'model' ? 'model' : 'user',
          parts: [{ text: m.text }]
        }));
      }

      const chat = ai.chats.create(chatOptions);

      const response = await chat.sendMessageStream({ message });
      
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Transfer-Encoding', 'chunked');

      for await (const chunk of response) {
        if (chunk.text) {
          res.write(chunk.text);
        }
      }
      res.end();
    } catch (error: any) {
      console.error("Chat proxy failed", error);
      if (error.message?.includes('API_KEY_INVALID') || error.message?.includes('API key not valid')) {
         res.status(400).json({ error: "The GEMINI_API_KEY is invalid. Please get a valid API key from https://aistudio.google.com/." });
      } else if (error.message?.includes('429') || error.message?.includes('exceeded your current quota') || error.status === 429) {
         res.status(429).json({ error: "You have exceeded your Gemini API quota. Please check your plan (https://ai.google.dev/gemini-api/docs/rate-limits) or try again later." });
      } else {
         res.status(500).json({ error: error.message || 'Internal server error' });
      }
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
