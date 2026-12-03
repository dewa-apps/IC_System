import { VercelRequest, VercelResponse } from '@vercel/node';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'fs';
import { join } from 'path';

// Attempt to load the built-in config if available
let appletConfig: any = {};
try {
  appletConfig = JSON.parse(readFileSync(join(process.cwd(), 'firebase-applet-config.json'), 'utf-8'));
} catch (e) {
  // Ignore
}

// Initialize Firebase Admin if not already initialized
if (!admin.apps.length) {
  try {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || appletConfig.projectId
      });
    } else {
       // Fallback for Vercel/Glitch if no env variable is set (might fail locally)
       admin.initializeApp();
    }
  } catch (e) {
    console.error("Firebase Admin initialization error", e);
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // CORS configuration
  res.setHeader('Access-Control-Allow-Credentials', 'true')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  )

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }
  
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const { secret, action, taskData } = req.body;
    
    // Simple secret check
    if (secret !== "SIRCLO_INVENTORY_SECRET_TASK") {
      return res.status(403).json({ error: "Unauthorized" });
    }

    let db: admin.firestore.Firestore;
    const dbId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || appletConfig.firestoreDatabaseId;
    if (dbId && dbId !== '(default)') {
      db = getFirestore(undefined, dbId);
    } else {
      db = admin.firestore();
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

      try {
        const directSnap = await db.collection("users").doc(cleanLower).get();
        if (directSnap.exists && directSnap.data()?.name) {
          return { id: directSnap.id, ...(directSnap.data() as Record<string, any>) };
        }

        const lowerSnap = await db.collection("users")
          .where("email", "==", cleanLower)
          .limit(1)
          .get();
        if (!lowerSnap.empty && lowerSnap.docs[0].data()?.name) {
          return { id: lowerSnap.docs[0].id, ...(lowerSnap.docs[0].data() as Record<string, any>) };
        }

        const rawTrimmed = rawEmailInput.trim();
        if (rawTrimmed !== cleanLower) {
          const rawSnap = await db.collection("users")
            .where("email", "==", rawTrimmed)
            .limit(1)
            .get();
          if (!rawSnap.empty && rawSnap.docs[0].data()?.name) {
            return { id: rawSnap.docs[0].id, ...(rawSnap.docs[0].data() as Record<string, any>) };
          }
        }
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

      if (!threadId) {
        return res.status(400).json({ success: false, message: "email_thread_id wajib diisi untuk mark_done." });
      }

      const existingTaskSnap = await db.collection("tasks")
        .where("email_thread_id", "==", threadId)
        .limit(1)
        .get();

      if (existingTaskSnap.empty) {
        return res.status(200).json({
          success: false,
          code: "TASK_NOT_FOUND",
          message: `Task dengan email_thread_id ${threadId} belum ditemukan di database.`
        });
      }

      const taskDoc = existingTaskSnap.docs[0];
      const existingTask = taskDoc.data();
      const currentStatus = String(existingTask.status || "TODO");
      const currentAssignee = String(existingTask.assignee || "").trim();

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
        updates.updated_at = admin.firestore.FieldValue.serverTimestamp();
        await taskDoc.ref.update(updates);

        try {
          await db.collection("activity_log").add({
            task_id: taskDoc.id,
            user: matchedUserName || doneDisplayName || doneEmail || "Email User",
            action: "Updated task via Email",
            details: logDetails.join("\n"),
            created_at: admin.firestore.FieldValue.serverTimestamp()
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
    
    // Find division based on requestor
    let division = "";
    if (taskData.requestor) {
      const pastTasks = await db.collection("tasks")
        .where("requestor", "==", taskData.requestor)
        .where("division", "!=", "")
        .limit(1)
        .get();
      if (!pastTasks.empty && pastTasks.docs[0].data().division) {
        division = pastTasks.docs[0].data().division;
      }
    }
    
    let authorName = taskData.authorName || taskData.authorId || taskData.requestor || "Unknown";
    
    // Also try to find the user in the database to map their name
    // authorId might be an email like "Name <email@domain.com>" or just "email@domain.com"
    try {
      let searchEmail = taskData.authorId || taskData.authorName || taskData.requestor;
      if (searchEmail.includes('<') && searchEmail.includes('>')) {
         const match = searchEmail.match(/<([^>]+)>/);
         if (match) searchEmail = match[1];
      }
      searchEmail = searchEmail.trim();
      
      const usersMatch = await db.collection("users")
        .where("email", "==", searchEmail)
        .limit(1)
        .get();
        
      if (!usersMatch.empty && usersMatch.docs[0].data().name) {
         authorName = usersMatch.docs[0].data().name;
      } else if ((taskData.authorId || "").includes('<')) {
         // Fallback to the name part of "Name <email>"
         const namePart = taskData.authorId.split('<')[0].trim();
         if (namePart) authorName = namePart.replace(/['"]/g, '');
      }
    } catch (e) {
      console.error("Error finding user for authorName", e);
    }

    const debugInfo: any = { 
      received_parent_id: taskData.parent_task_id, 
      parent_id_type: typeof taskData.parent_task_id 
    };

    // Check if this task should be appended as a subtask to an existing task
    if (taskData.parent_task_id) {
      const parentId = String(taskData.parent_task_id).trim().toUpperCase();
      debugInfo.parsed_parent_id = parentId;
      
      try {
        const parentTasks = await db.collection("tasks")
          .where("display_id", "==", parentId)
          .limit(1)
          .get();
          
        debugInfo.is_parent_empty = parentTasks.empty;
          
        if (!parentTasks.empty) {
          const parentDoc = parentTasks.docs[0];
          const parentData = parentDoc.data();
          const existingSubtasks = parentData.subtasks || [];
          
          // Prevent duplicates by checking if subtask with same title exists
          const isDuplicate = existingSubtasks.some((st: any) => st.title === taskData.title);
          
          if (!isDuplicate) {
            const newSubtask = {
              id: Math.random().toString(36).substr(2, 9),
              title: taskData.title,
              completed: false,
              due_date: taskData.due_date || ''
            };
            
            await parentDoc.ref.update({
              subtasks: [...existingSubtasks, newSubtask],
              updated_at: admin.firestore.FieldValue.serverTimestamp()
            });
            
            // Log activity for adding subtask
            try {
              await db.collection("activity_log").add({
                task_id: parentDoc.id,
                user: authorName,
                action: "Added Subtask via Email",
                details: `Title: ${newSubtask.title}`,
                created_at: admin.firestore.FieldValue.serverTimestamp()
              });
            } catch (logError) {
              console.error("Error creating activity log for subtask:", logError);
            }
          }
          
          return res.status(200).json({ success: true, message: "Added as subtask", id: parentDoc.id, debug: debugInfo });
        } else {
          // Jika tidak ditemukan, gagalkan secara tegas agar pengguna tahu!
          return res.status(200).json({ 
            success: false, 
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

    const sanitizeEmailTaskDescription = (rawDesc: unknown): string => {
      if (!rawDesc) return "";
      const str = String(rawDesc).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
      if (!str) return "";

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

    const normalizedThreadId = String(taskData.email_thread_id || taskData.thread_id || taskData.threadId || "").trim();
    const normalizedMessageId = String(taskData.email_message_id || taskData.message_id || taskData.messageId || "").trim();
    const normalizedEmailSubject = String(taskData.email_subject || taskData.subject || (normalizedThreadId ? taskData.title : "") || "").trim();
    const normalizedEmailFrom = normalizeEmailList(taskData.email_from || taskData.from || (normalizedThreadId ? taskData.requestor : ""));
    const normalizedEmailTo = normalizeEmailList(taskData.email_to || taskData.to);
    const normalizedEmailCc = normalizeEmailList(taskData.email_cc || taskData.cc);

    // Duplicate check based on email thread id
    if (normalizedThreadId) {
      const existingInfo = await db.collection("tasks")
        .where("email_thread_id", "==", normalizedThreadId)
        .limit(1)
        .get();
      if (!existingInfo.empty) {
        return res.status(200).json({ success: true, message: "Task already created for this email thread.", id: existingInfo.docs[0].id });
      }
    }

    // Generate sequence display_id
    const metadataRef = db.collection('metadata').doc('taskSequence');
    const newDisplayId = await db.runTransaction(async (transaction) => {
      const metadataDoc = await transaction.get(metadataRef);
      let currentMax = 0;
      if (metadataDoc.exists && metadataDoc.data()?.lastNumber) {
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

    const newTaskPayload: Record<string, any> = {
      ...taskData,
      description: sanitizeEmailTaskDescription(taskData.description),
      authorName: authorName,
      division: division,
      display_id: newDisplayId,
      created_at: admin.firestore.FieldValue.serverTimestamp(),
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (hasEmailOrigin) {
      newTaskPayload.email_thread_id = normalizedThreadId;
      newTaskPayload.email_message_id = normalizedMessageId;
      newTaskPayload.email_subject = normalizedEmailSubject;
      newTaskPayload.email_from = normalizedEmailFrom;
      newTaskPayload.email_to = normalizedEmailTo;
      newTaskPayload.email_cc = normalizedEmailCc;
    }

    // Create a task
    const result = await db.collection("tasks").add(newTaskPayload);

    // Log activity
    try {
      await db.collection("activity_log").add({
        task_id: result.id,
        user: authorName,
        action: "Created task",
        details: `Title: ${taskData.title}`,
        created_at: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (logError) {
      console.error("Error creating activity log:", logError);
    }

    return res.status(200).json({ success: true, id: result.id, is_new_task: true, debug: debugInfo });
  } catch (error) {
    console.error("Error creating task from webhook:", error);
    return res.status(500).json({ error: String(error) });
  }
}
