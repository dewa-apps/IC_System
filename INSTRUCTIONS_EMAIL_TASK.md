# Panduan Integrasi Email ke Task

Untuk merealisasikan flow pembuatan task otomatis via email dari `inventorycontrol@sirclo.com` beradasarkan `#task#`, kita akan menggunakan **Google Apps Script (GAS)** terhubung ke akun Gmail Anda dan sebuah **Webhook** di server aplikasi ini.

## 1. Webhook di Server
Aplikasi Anda sekarang memiliki Endpoint Webhook `POST /api/webhooks/email-task` yang sudah siap menerima payload dari Google Apps Script. Server juga otomatis akan:
- Menghindari duplikasi dengan mengecek `email_thread_id`
- Memberikan Task ID berurutan (`IC-000XX`)
- Melengkapi *Division* sesuai riwayat task Requestor sebelumnya
- Menyimpan detail metadata email (`email_thread_id`, `email_message_id`, `email_subject`, `email_from`, `email_to`, `email_cc`) agar aplikasi dapat menampilkan info asal email dan mengirim **Reply All** saat task di-assign atau dibalas manual.
- Mengubah status task menjadi **`DONE`** otomatis ketika ditemukan `#Done#` di thread email yang memiliki `#task#` (**kecuali** task yang sudah berstatus **`CLOSED`** akan tetap `CLOSED`), sekaligus mengisi **Assignee** secara otomatis apabila masih kosong dan email pengirim `#Done#` terdaftar di daftar **Users** aplikasi (tercatat di **Activity Log** tanpa mengirim email otomatis).

> **Catatan Server**: Jika sebelumnya Anda menghapus file `firebase-applet-config.json`, harap jalankan Firebase setup kembali karena file tersebut terhapus di lingkungan pengembangan. Aplikasi saat ini menggunakan konfigurasi demo.

## 2. Solusi Google Apps Script untuk Email Group (Google Groups)

Karena `inventorycontrol@sirclo.com` adalah **Google Group** (bukan email personal yang bisa login langsung ke Gmail), Anda tidak dapat "login ke inbox" email tersebut untuk mensetting script. Namun karena setiap email yang terkirim ke Group tersebut akan masuk ke akun personal anggota tim di dalamnya (misalnya Anda, Reva, Tono), Anda memiliki 2 opsi solusi:

### Opsi A (Rekomendasi, Paling Mudah): Gunakan Akun Personal Anda/PIC
Jalankan Google Apps Script di akun Gmail personal Anda (atau salah satu PIC di tim) yang tergabung dalam grup `inventorycontrol@sirclo.com`. Script akan membaca email yang masuk ke kotak masuk (inbox) tim tersebut melalui inbox Anda.

Langkah-langkah Opsi A:
1. Buka [Google Apps Script (script.google.com)](https://script.google.com/) menggunakan akun Gmail Anda sendiri (misal: `dewangga@sirclo.com`).
2. Buat **Project Baru**.
3. Hapus kode default dan *paste* kode di bawah ini:

```javascript
/*
 * Script untuk mengecek email baru yang ditujukan ke inventorycontrol@sirclo.com
 * yang mengandung regex #task# dan mengirimkannya otomatis menjadi Task.
 * 
 * Update: Menggunakan Gmail Label untuk menghindari skip pada email yang 
 * sudah terbaca (read) atau email yang Anda kirim sendiri (sent).
 */

function processEmailTasks() {
  var labelName = "IC-Task-Created";
  var processedLabel = GmailApp.getUserLabelByName(labelName);
  
  // Buat label otomatis jika belum ada di Gmail Anda
  if (!processedLabel) {
    processedLabel = GmailApp.createLabel(labelName);
  }

  var doneLabelName = "IC-Task-Done";
  var doneLabel = GmailApp.getUserLabelByName(doneLabelName);
  if (!doneLabel) {
    doneLabel = GmailApp.createLabel(doneLabelName);
  }

  // Label penanda gagal permanen setelah melebihi batas retry (mencegah loop Firestore tiap menit)
  var errorLabelName = "IC-Task-Error";
  var errorLabel = GmailApp.getUserLabelByName(errorLabelName);
  if (!errorLabel) {
    errorLabel = GmailApp.createLabel(errorLabelName);
  }

  var MAX_RETRIES = 3;
  var MAX_THREADS_PER_RUN = 20;
  var MAX_SEARCH_THREADS = 100;

  // URL untuk endpoint webhook di server kita
  // Karena script dijalankan dari luar (Apps Script), Anda harus menggunakan URL public (misalnya Vercel Anda).
  // Jangan gunakan URL Dev AI Studio karena diproteksi oleh proxy autentikasi Google.
  var webhookUrl = "https://ic-system.vercel.app/api/webhooks/email-task";
  var secretKey = "SIRCLO_INVENTORY_SECRET_TASK";

  // Cari thread yang ditujukan ke grup, ada #task# atau #parent_task# dan BELUM dilabeli
  // Catatan: Gmail Search mengabaikan simbol '#', sehingga hasil search masih bisa mengandung kata biasa "task"
  // (termasuk dari isi lampiran PDF/Excel). Validasi regex ketat dilakukan di bawah.
  var query = 'to:inventorycontrol@sirclo.com ("#task#" OR "#parent_task#") -label:' + labelName + ' -label:' + errorLabelName;
  var threads = GmailApp.search(query, 0, MAX_SEARCH_THREADS);
  var candidateDoneThreads = [];
  var candidateDoneMap = {};
  var processedCreateCount = 0;
  
  for (var i = 0; i < threads.length; i++) {
    if (processedCreateCount >= MAX_THREADS_PER_RUN) {
      break;
    }

    var thread = threads[i];
    var threadSig = getThreadSignature(thread);
    if (isThreadScannedWithoutTag("create", thread.getId(), threadSig)) {
      continue;
    }

    var messages = thread.getMessages();
    var firstMessage = messages[0];
    
    // Cari pesan balasan mana yang menyertakan teks #task# atau #parent_task# pada isi aslinya (bukan kutipan reply)
    var taskMessage = null;
    var taskMessageIndex = -1;
    for (var j = messages.length - 1; j >= 0; j--) {
      var ownBody = extractOwnEmailBody(messages[j].getPlainBody() || "");
      if (/#(?:task|parent_task|subtask)#/i.test(ownBody)) {
        taskMessage = messages[j];
        taskMessageIndex = j;
        break;
      }
    }
    if (!taskMessage) {
      for (var j2 = messages.length - 1; j2 >= 0; j2--) {
        var rawBody = messages[j2].getPlainBody() || messages[j2].getBody();
        if (/#(?:task|parent_task|subtask)#/i.test(rawBody)) {
          taskMessage = messages[j2];
          taskMessageIndex = j2;
          break;
        }
      }
    }
    
    if (!taskMessage) {
      // JANGAN beri label IC-Task-Created jika memang belum ada #task#/#parent_task# valid
      // (misal Gmail hanya mencocokkan kata biasa "task" di body atau lampiran).
      // Simpan signature thread di cache agar tidak dibaca ulang sampai ada balasan baru.
      markThreadScannedWithoutTag("create", thread.getId(), threadSig);
      continue;
    }

    processedCreateCount++;
    
    // Tentukan pesan target yang merupakan request aslinya
    // (Berdasarkan tombol "Reply" yang ditekan Reva / In-Reply-To header)
    var requestMessage = null;
    var inReplyTo = taskMessage.getHeader("In-Reply-To");
    
    if (inReplyTo) {
      var targetId = inReplyTo.trim();
      for (var k = 0; k < messages.length; k++) {
        var msgId = messages[k].getHeader("Message-ID");
        if (msgId && msgId.trim() === targetId) {
          requestMessage = messages[k];
          break;
        }
      }
    }
    
    // Fallback: Jika tidak ditemukan In-Reply-To (atau error), gunakan pesan sebelum balasan Reva di thread
    if (!requestMessage) {
      requestMessage = (taskMessageIndex > 0) ? messages[taskMessageIndex - 1] : taskMessage;
    }
    
    // Request Date dari email original/target
    var requestDate = requestMessage.getDate();
    var dueDate = addWorkingDays(requestDate, 3);
    
    // Ambil description dari #task# (mendukung wrap baris Gmail, bold *...*, serta berhenti di #tag# atau header balasan "On ... wrote:")
    var bodyText = taskMessage.getPlainBody() || "";
    var description = extractTaskDescription(bodyText);
    
    // Ambil parent_task_id jika ini harus masuk sebagai subtask ke task lain
    var parentTaskId = null;
    var parentMatch = bodyText.match(/^[ \t]*[*_]*#parent_task#[ \t]*([^\r\n]*)/im);
    if (parentMatch && parentMatch[1]) {
      var rawId = cleanTagValue(parentMatch[1]);
      // Mengambil pola IC-XXXXX untuk menghindari teks tidak perlu ikut masuk
      var exactMatch = rawId.match(/IC-\d+/i);
      if (exactMatch) {
        parentTaskId = exactMatch[0].toUpperCase();
      } else if (rawId) {
        parentTaskId = rawId.toUpperCase();
      }
      Logger.log("Ditemukan Parent Task ID: " + parentTaskId);
    }
    
    // Ambil category dari #category#
    var category = "General";
    var categoryMatch = bodyText.match(/^[ \t]*[*_]*#category#[ \t]*([^\r\n]*)/im);
    if (categoryMatch && categoryMatch[1]) {
      var parsedCategory = cleanTagValue(categoryMatch[1]);
      if (parsedCategory) {
        category = parsedCategory;
      }
    }

    // Ambil priority dari #priority#
    var priority = "LOW";
    var priorityMatch = bodyText.match(/^[ \t]*[*_]*#priority#[ \t]*([^\r\n]*)/im);
    if (priorityMatch && priorityMatch[1]) {
      var parsedPriority = cleanTagValue(priorityMatch[1]).toUpperCase();
      var validPriorities = ["LOW", "MEDIUM", "HIGH", "URGENT"];
      if (validPriorities.indexOf(parsedPriority) !== -1) {
        priority = parsedPriority;
      }
    }
    
    // Ambil subtasks dari baris yang mengandung #subtask#
    var subtasks = [];
    var subtaskRegex = /^[ \t]*[*_]*#subtask#[ \t]*([^\r\n]*)/gim;
    var subtaskMatch;
    while ((subtaskMatch = subtaskRegex.exec(bodyText)) !== null) {
      if (subtaskMatch[1]) {
        var subTitle = cleanTagValue(subtaskMatch[1]);
        if (subTitle) {
          subtasks.push({
            id: Utilities.getUuid(),
            title: subTitle,
            completed: false
          });
        }
      }
    }
    
    // Ambil requester dan creator
    var requestorRaw = requestMessage.getFrom();
    var requestorName = extractNameFromEmail(requestorRaw);
    
    var creatorRaw = taskMessage.getFrom();
    var creatorName = extractNameFromEmail(creatorRaw);
    
    var rawSubject = firstMessage.getSubject() || requestMessage.getSubject() || "";
    var summary = cleanSubject(rawSubject);

    // Kumpulkan seluruh peserta email (From, To, CC) untuk kebutuhan Reply All dari detail task
    var emailFrom = requestorRaw || "";
    var emailTo = mergeEmailHeaders([requestMessage.getTo(), taskMessage.getTo()]);
    var emailCc = mergeEmailHeaders([requestMessage.getCc(), taskMessage.getCc()]);
    
    var taskData = {
      title: summary,
      description: description,
      status: "TODO",
      priority: priority,
      category: category,
      requestor: requestorName,
      authorId: creatorName, 
      request_date: formatDateStr(requestDate),
      due_date: formatDateStr(dueDate),
      email_thread_id: thread.getId(),
      email_message_id: requestMessage.getId(),
      email_subject: rawSubject,
      email_from: emailFrom,
      email_to: emailTo,
      email_cc: emailCc,
      subtasks: subtasks,
      parent_task_id: parentTaskId
    };
    
    var payload = {
      secret: secretKey,
      taskData: taskData
    };
    
    try {
      var options = {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      };
      var response = UrlFetchApp.fetch(webhookUrl, options);
      var statusCode = response.getResponseCode();
      var responseText = response.getContentText();
      Logger.log("Response Backend (HTTP " + statusCode + "): " + responseText);
      if (statusCode >= 500 || statusCode === 429) {
        Logger.log("Error sementara server/kuota (HTTP " + statusCode + ") untuk thread " + thread.getId() + " — tidak diberi label " + errorLabelName + ", akan dicoba ulang otomatis.");
        continue;
      }
      try {
        var result = JSON.parse(responseText);
        if (result.success) {
           Logger.log("Sukses ID: " + result.id);
           if (result.message) {
              Logger.log("Message: " + result.message);
           }
           // Tandai dengan label agar script tidak mengeksekusinya lagi di siklus berikutnya
           thread.addLabel(processedLabel);
           clearThreadRetryCount("create", thread.getId());
           clearThreadScannedWithoutTag("create", thread.getId());
           if (!candidateDoneMap[thread.getId()] && threadHasDoneHashtag(messages)) {
             candidateDoneMap[thread.getId()] = true;
             candidateDoneThreads.push(thread);
           }
        } else if (result.transient || result.cached) {
           Logger.log("Skip hitung retry (respons sementara/cache) untuk thread " + thread.getId() + ": " + (result.message || result.error || ""));
        } else {
           Logger.log("Gagal memproses Task: " + (result.message || result.error || ""));
           var failCount = incrementThreadRetryCount("create", thread.getId());
           if (failCount >= MAX_RETRIES) {
             Logger.log("Melewati batas retry (" + MAX_RETRIES + "x) untuk thread " + thread.getId() + " — diberi label " + errorLabelName);
             thread.addLabel(errorLabel);
             clearThreadRetryCount("create", thread.getId());
           }
        }
      } catch (parseError) {
        Logger.log("Respon backend bukan JSON valid: " + responseText);
      }
    } catch (e) {
      Logger.log("Error Thread " + thread.getId() + " - " + e.toString());
    }
  }

  // Jalankan pengecekan #Done# pada thread yang sudah punya #task# / IC-Task-Created
  processDoneEmailTasks(webhookUrl, secretKey, labelName, doneLabelName, doneLabel, errorLabelName, errorLabel, MAX_RETRIES, MAX_THREADS_PER_RUN, MAX_SEARCH_THREADS, candidateDoneThreads);
}

function processDoneEmailTasks(webhookUrl, secretKey, createdLabelName, doneLabelName, doneLabel, errorLabelName, errorLabel, maxRetries, maxThreadsPerRun, maxSearchThreads, candidateDoneThreads) {
  // Ambil langsung thread aktif berlabel IC-Task-Created (diurutkan dari balasan terbaru)
  // agar tidak tergantung pada tokenisasi Gmail Search terhadap simbol '#done#'.
  // Thread yang belum berubah di-skip lewat CacheService (0 baca Firestore & <1 detik).
  var activeCreatedQuery = 'label:' + createdLabelName + ' -label:' + doneLabelName + ' -label:' + errorLabelName;
  var searchThreads = GmailApp.search(activeCreatedQuery, 0, maxSearchThreads || 100);

  // Pencarian tambahan khusus thread baru yang mungkin belum sempat berlabel IC-Task-Created
  var fallbackUnlabeledQuery = 'to:inventorycontrol@sirclo.com task done -label:' + createdLabelName + ' -label:' + doneLabelName + ' -label:' + errorLabelName + ' newer_than:14d';
  var fallbackThreads = GmailApp.search(fallbackUnlabeledQuery, 0, 20);

  var seenThreadIds = {};
  var allThreads = [];
  var isFromCreatedLabelQuery = {};
  var processedDoneCount = 0;
  var skippedCacheCount = 0;
  var skippedNoTagCount = 0;

  for (var c = 0; c < candidateDoneThreads.length; c++) {
    var cThread = candidateDoneThreads[c];
    var cId = cThread.getId();
    if (!seenThreadIds[cId]) {
      seenThreadIds[cId] = true;
      isFromCreatedLabelQuery[cId] = true;
      allThreads.push(cThread);
    }
  }

  for (var s = 0; s < searchThreads.length; s++) {
    var sThread = searchThreads[s];
    var sId = sThread.getId();
    if (!seenThreadIds[sId]) {
      seenThreadIds[sId] = true;
      isFromCreatedLabelQuery[sId] = true;
      allThreads.push(sThread);
    }
  }

  for (var f = 0; f < fallbackThreads.length; f++) {
    var fThread = fallbackThreads[f];
    var fId = fThread.getId();
    if (!seenThreadIds[fId]) {
      seenThreadIds[fId] = true;
      allThreads.push(fThread);
    }
  }

  // Ambil cache batch sekali jalan agar pengecekan thread yang belum berubah sangat cepat
  var cacheKeys = [];
  for (var ck = 0; ck < allThreads.length; ck++) {
    cacheKeys.push(getNoTagCacheKey("done", allThreads[ck].getId()));
  }
  var cachedMap = getCachedNoTagMap(cacheKeys);
  var newCacheEntries = {};

  for (var i = 0; i < allThreads.length; i++) {
    if (processedDoneCount >= maxThreadsPerRun) {
      break;
    }

    var thread = allThreads[i];
    var threadId = thread.getId();
    var cacheKey = getNoTagCacheKey("done", threadId);
    var doneThreadSig = getThreadSignature(thread);

    if (doneThreadSig && cachedMap[cacheKey] === doneThreadSig) {
      skippedCacheCount++;
      continue;
    }

    if (threadHasLabelName(thread, doneLabelName) || threadHasLabelName(thread, errorLabelName)) {
      continue;
    }

    var messages = thread.getMessages();
    var hasCreatedOrTask = isFromCreatedLabelQuery[threadId] || threadHasLabelName(thread, createdLabelName) || threadHasTaskHashtag(messages);
    if (!hasCreatedOrTask) {
      if (doneThreadSig) newCacheEntries[cacheKey] = doneThreadSig;
      skippedNoTagCount++;
      continue;
    }

    var doneMessage = findFirstDoneMessage(messages);
    if (!doneMessage) {
      // JANGAN beri label IC-Task-Done jika memang belum ada hashtag #done# asli!
      // Catat log diagnostik hanya jika #done# muncul di teks mentah (misal di dalam kutipan reply).
      if (threadHasRawDoneHashtag(messages)) {
        Logger.log("[DONE-SKIP-QUOTE] \"" + thread.getFirstMessageSubject() + "\" — #done# hanya terdeteksi di bagian kutipan reply.");
      }
      // Simpan signature thread di cache agar tidak dibaca ulang sampai ada balasan email baru.
      if (doneThreadSig) newCacheEntries[cacheKey] = doneThreadSig;
      skippedNoTagCount++;
      continue;
    }

    processedDoneCount++;

    var fallbackTicketId = extractTicketDisplayIdFromThread(messages);
    Logger.log("[DONE] Memproses thread: \"" + thread.getFirstMessageSubject() + "\" (threadId=" + threadId + (fallbackTicketId ? ", tiket=" + fallbackTicketId : "") + ")");
    var payload = {
      secret: secretKey,
      action: "mark_done",
      email_thread_id: threadId,
      display_id: fallbackTicketId || "",
      done_by_email: doneMessage.getFrom(),
      done_message_id: doneMessage.getId()
    };

    try {
      var response = UrlFetchApp.fetch(webhookUrl, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      var statusCode = response.getResponseCode();
      var responseText = response.getContentText();
      Logger.log("Response #Done# Backend (HTTP " + statusCode + "): " + responseText);
      if (statusCode >= 500 || statusCode === 429) {
        Logger.log("Error sementara server/kuota (HTTP " + statusCode + ") pada #Done# thread " + threadId + " — tidak diberi label " + errorLabelName + ", akan dicoba ulang otomatis.");
        continue;
      }
      try {
        var result = JSON.parse(responseText);
        if (result.success) {
          Logger.log("Sukses proses #Done# task: " + (result.display_id || result.id) + (result.skipped_closed ? " (status CLOSED dilewati)" : ""));
          thread.addLabel(doneLabel);
          clearThreadRetryCount("done", threadId);
          clearThreadScannedWithoutTag("done", threadId);
        } else if (result.transient || result.cached) {
          Logger.log("Skip hitung retry #Done# (respons sementara/cache) untuk thread " + threadId + ": " + (result.message || result.error || ""));
        } else {
          Logger.log("Belum bisa mark DONE (" + threadId + "): " + (result.message || result.error || ""));
          var doneFailCount = incrementThreadRetryCount("done", threadId);
          if (doneFailCount >= maxRetries) {
            Logger.log("Melewati batas retry #Done# (" + maxRetries + "x) untuk thread " + threadId + " — diberi label " + errorLabelName);
            thread.addLabel(errorLabel);
            clearThreadRetryCount("done", threadId);
          }
        }
      } catch (parseErr) {
        Logger.log("Respon #Done# backend bukan JSON valid: " + responseText);
      }
    } catch (err) {
      Logger.log("Error #Done# Thread " + threadId + " - " + err.toString());
    }
  }

  putCachedNoTagMap(newCacheEntries);
  Logger.log("[DONE-SUMMARY] Kandidat: " + allThreads.length + " | cacheSkip: " + skippedCacheCount + " | belumAda#done#: " + skippedNoTagCount + " | kirimWebhook: " + processedDoneCount);
}

// ======================== Helpers ========================
function getRetryPropKey(scope, threadId) {
  return "ic_retry_" + scope + "_" + threadId;
}

function incrementThreadRetryCount(scope, threadId) {
  try {
    var props = PropertiesService.getScriptProperties();
    var key = getRetryPropKey(scope, threadId);
    var next = (parseInt(props.getProperty(key) || "0", 10) || 0) + 1;
    props.setProperty(key, String(next));
    return next;
  } catch (e) {
    return 1;
  }
}

function clearThreadRetryCount(scope, threadId) {
  try {
    PropertiesService.getScriptProperties().deleteProperty(getRetryPropKey(scope, threadId));
  } catch (e) {}
}

function getThreadSignature(thread) {
  try {
    return String(thread.getLastMessageDate().getTime()) + "_" + String(thread.getMessageCount());
  } catch (e) {
    return "";
  }
}

function getNoTagCacheKey(scope, threadId) {
  return "ic_notag_v2_" + scope + "_" + threadId;
}

function getCachedNoTagMap(keys) {
  if (!keys || keys.length === 0) return {};
  try {
    return CacheService.getScriptCache().getAll(keys) || {};
  } catch (e) {
    return {};
  }
}

function putCachedNoTagMap(entries) {
  if (!entries) return;
  var hasKeys = false;
  for (var k in entries) {
    if (entries.hasOwnProperty(k)) {
      hasKeys = true;
      break;
    }
  }
  if (!hasKeys) return;
  try {
    // Cache maksimal 6 jam (21600 detik); otomatis batal jika ada pesan baru karena signature berubah
    CacheService.getScriptCache().putAll(entries, 21600);
  } catch (e) {}
}

function isThreadScannedWithoutTag(scope, threadId, signature) {
  if (!signature) return false;
  try {
    return CacheService.getScriptCache().get(getNoTagCacheKey(scope, threadId)) === signature;
  } catch (e) {
    return false;
  }
}

function markThreadScannedWithoutTag(scope, threadId, signature) {
  if (!signature) return;
  try {
    // Cache maksimal 6 jam (21600 detik); otomatis batal jika ada pesan baru karena signature berubah
    CacheService.getScriptCache().put(getNoTagCacheKey(scope, threadId), signature, 21600);
  } catch (e) {}
}

function clearThreadScannedWithoutTag(scope, threadId) {
  try {
    CacheService.getScriptCache().remove(getNoTagCacheKey(scope, threadId));
  } catch (e) {}
}
function extractNameFromEmail(senderStr) {
  var match = senderStr.match(/^(.*?)\s*</);
  return match ? match[1].replace(/"/g, '').trim() : senderStr;
}

function cleanSubject(subject) {
  return subject.replace(/^Re:\s*/i, "").replace(/^Fwd:\s*/i, "").trim();
}

function formatDateStr(date) {
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

function addWorkingDays(startDate, days) {
  var result = new Date(startDate.getTime());
  var count = 0;
  while (count < days) {
    result.setDate(result.getDate() + 1);
    var dayOfWeek = result.getDay();
    // Skip Weekend
    // 0 = Sunday, 6 = Saturday
    if (dayOfWeek !== 0 && dayOfWeek !== 6) {
      count++;
    }
  }
  return result;
}

function cleanTagValue(raw) {
  return String(raw || "")
    .replace(/\s+#(?:task|category|priority|subtask|parent_task|done)#.*$/i, "")
    .replace(/[*_]+$/g, "")
    .trim();
}

function isDirectiveTagLine(line) {
  return /^[ \t]*[*_]*#(?:task|category|priority|subtask|parent_task|done)#/i.test(line || "");
}

function isReplyQuoteBoundary(lines, index, stopAtSignature) {
  var shouldStopAtSig = stopAtSignature !== false;
  var line = (lines[index] || "").replace(/\u00a0|\u202f/g, " ").trim();
  if (!line) return false;
  if (/^>/.test(line)) return true;
  if (shouldStopAtSig && /^--\s*$/.test(lines[index] || "")) return true;
  if (/^-{4,}\s*(?:Original Message|Forwarded message)\s*-{4,}/i.test(line)) return true;
  if (/^_{5,}$/.test(line)) return true;
  if (/^(?:From|Dari)\s*:\s*.+@/i.test(line)) return true;
  if (/^(?:On|Pada)\s+.{3,160}(?:wrote|menulis)\s*:\s*$/i.test(line)) return true;
  if (/^On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,\s+[A-Za-z]+\s+\d{1,2},\s+\d{4}\s+at\s+\d{1,2}:\d{2}/i.test(line)) return true;
  if (/^On\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+(?:at\s+)?\d{1,2}[:.]\d{2}/i.test(line)) return true;
  if (/^Pada\s+(?:Sen|Sel|Rab|Kam|Jum|Sab|Min)[a-z]*,\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}\s+pukul\s+\d{1,2}[:.]\d{2}/i.test(line)) return true;

  var nextLine = (lines[index + 1] || "").replace(/\u00a0|\u202f/g, " ").trim();
  if (nextLine && /^(?:On|Pada)\s+/i.test(line) && /(?:wrote|menulis)\s*:\s*$/i.test(nextLine)) {
    return true;
  }
  return false;
}

function escapeEmailHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatPlainParagraphToHtml(paragraphText) {
  var escaped = escapeEmailHtml(paragraphText);
  // Ubah format bold Gmail (*teks*) menjadi <strong>teks</strong>
  return escaped.replace(/(^|[\s([{"'“‘])\*(\S(?:[^*\n]*?\S)?)\*(?=$|[\s.,;:!?)\]}"'”’])/g, "$1<strong>$2</strong>");
}

function extractTaskDescription(bodyText) {
  var normalized = String(bodyText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  var lines = normalized.split("\n");
  var startIdx = -1;
  var inlineText = "";

  for (var i = 0; i < lines.length; i++) {
    var lineMatch = lines[i].match(/#task#[ \t]*(.*)$/i);
    if (lineMatch) {
      startIdx = i;
      inlineText = (lineMatch[1] || "")
        .replace(/\s*#(?:category|priority|subtask|parent_task|done)#.*$/i, "")
        .trim();
      break;
    }
  }

  if (startIdx === -1) return "";

  var paragraphs = [];
  var currentLines = [];
  if (inlineText) {
    currentLines.push(inlineText);
  }

  for (var j = startIdx + 1; j < lines.length; j++) {
    var rawLine = lines[j];
    var trimmedLine = rawLine.trim();

    if (isDirectiveTagLine(rawLine) || isReplyQuoteBoundary(lines, j)) {
      break;
    }

    if (!trimmedLine) {
      if (currentLines.length > 0) {
        paragraphs.push(currentLines.join(" "));
        currentLines = [];
      }
      continue;
    }

    var cleanLine = trimmedLine.replace(/\s*#(?:category|priority|subtask|parent_task|done)#.*$/i, "").trim();
    if (cleanLine) {
      currentLines.push(cleanLine);
    }
    if (cleanLine !== trimmedLine) {
      break;
    }
  }

  if (currentLines.length > 0) {
    paragraphs.push(currentLines.join(" "));
  }

  if (paragraphs.length === 0) return "";

  if (paragraphs.length === 1) {
    return formatPlainParagraphToHtml(paragraphs[0]);
  }

  return paragraphs.map(function(p) {
    return "<p>" + formatPlainParagraphToHtml(p) + "</p>";
  }).join("");
}

function extractOwnEmailBody(bodyText, stopAtSignature) {
  var normalized = String(bodyText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  var lines = normalized.split("\n");
  var ownLines = [];

  for (var i = 0; i < lines.length; i++) {
    if (isReplyQuoteBoundary(lines, i, stopAtSignature)) {
      break;
    }
    ownLines.push(lines[i]);
  }

  return ownLines.join("\n");
}

function stripInvisibleChars(text) {
  return String(text || "").replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "");
}

function hasTaskHashtag(ownBody) {
  return /#task#/i.test(stripInvisibleChars(ownBody));
}

function hasDoneHashtag(ownBody) {
  return /#done#/i.test(stripInvisibleChars(ownBody));
}

function threadHasLabelName(thread, targetLabelName) {
  var labels = thread.getLabels();
  for (var i = 0; i < labels.length; i++) {
    if (labels[i].getName() === targetLabelName) {
      return true;
    }
  }
  return false;
}

function threadHasTaskHashtag(messages) {
  for (var i = 0; i < messages.length; i++) {
    var ownBody = extractOwnEmailBody(messages[i].getPlainBody() || "", true);
    if (hasTaskHashtag(ownBody)) {
      return true;
    }
  }
  return false;
}

function threadHasDoneHashtag(messages) {
  return findFirstDoneMessage(messages) !== null;
}

function extractOwnHtmlText(htmlBody, stopAtSignature) {
  if (!htmlBody) return "";
  var quoteClassPattern = stopAtSignature === false
    ? /<div[^>]*class=["'][^"']*gmail_(?:quote|extra)[^"']*["'][\s\S]*$/i
    : /<div[^>]*class=["'][^"']*gmail_(?:quote|extra|signature)[^"']*["'][\s\S]*$/i;
  var stripped = String(htmlBody)
    .replace(quoteClassPattern, "")
    .replace(/<blockquote[\s\S]*$/i, "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&#35;/g, "#");
  return extractOwnEmailBody(stripped, stopAtSignature);
}

function threadHasRawDoneHashtag(messages) {
  for (var i = 0; i < messages.length; i++) {
    if (hasDoneHashtag(messages[i].getPlainBody() || "") || hasDoneHashtag(messages[i].getBody() || "")) {
      return true;
    }
  }
  return false;
}

function findFirstDoneMessage(messages) {
  for (var i = 0; i < messages.length; i++) {
    // stopAtSignature=false agar #done# yang tertulis di dekat/bawah garis "--" signature tetap terbaca,
    // sementara kutipan email balasan sebelumnya (On/Pada...menulis, >, gmail_quote, blockquote) tetap diabaikan.
    var ownPlain = extractOwnEmailBody(messages[i].getPlainBody() || "", false);
    if (hasDoneHashtag(ownPlain)) {
      return messages[i];
    }
    var ownHtml = extractOwnHtmlText(messages[i].getBody() || "", false);
    if (hasDoneHashtag(ownHtml)) {
      return messages[i];
    }
  }
  return null;
}

// Ambil Nomor Tiket resmi (misal IC-01367) dari email auto-reply "Update Progress Request"
// sebagai fallback jika email_thread_id berbeda antar akun Gmail / thread terpecah.
function extractTicketDisplayIdFromThread(messages) {
  for (var i = messages.length - 1; i >= 0; i--) {
    var plain = String(messages[i].getPlainBody() || "");
    var plainMatch = plain.match(/Nomor\s+Tiket[\s:\r\n]*#?(IC-\d{4,})/i);
    if (plainMatch && plainMatch[1]) {
      return plainMatch[1].toUpperCase();
    }
    var html = String(messages[i].getBody() || "");
    var htmlMatch = html.match(/Nomor\s+Tiket[\s\S]{0,120}?#?(IC-\d{4,})/i);
    if (htmlMatch && htmlMatch[1]) {
      return htmlMatch[1].toUpperCase();
    }
  }
  return "";
}

function mergeEmailHeaders(headerList) {
  var seen = {};
  var results = [];
  for (var i = 0; i < headerList.length; i++) {
    var raw = headerList[i];
    if (!raw) continue;
    var parts = String(raw).split(/[,;]+/);
    for (var j = 0; j < parts.length; j++) {
      var item = parts[j].trim();
      if (!item) continue;
      var match = item.match(/<([^>]+)>/);
      var key = (match ? match[1] : item).trim().toLowerCase();
      if (!key || seen[key]) continue;
      seen[key] = true;
      results.push(item);
    }
  }
  return results.join(", ");
}
```

## 3. Set Trigger Otomatis
1. Setelah code disimpan di Google Apps Script, pergilah ke ikon menu **Triggers** (gambar jam alarm di menu kiri).
2. Klik tombol `+ Add Trigger` (kanan bawah).
3. Atur configurasi berikut:
   - **Choose which function to run:** `processEmailTasks`
   - **Select event source:** `Time-driven`
   - **Select type of time based trigger:** `Minutes timer`
   - **Select minute interval:** `Every 5 minutes` *(disarankan untuk menghemat kuota Firestore; hindari 1 menit jika tidak mendesak)*
4. Simpan trigger. Script akan meminta izin (authorization) untuk mengakses Gmail dan external request (URL Fetch) Anda. Klik Allow.

## 4. Index Firestore yang Wajib Dibuat (Hemat Kuota Enterprise)
Pada **Firestore Enterprise Edition**, *single-field index* tidak dibuat otomatis. Tanpa index, setiap query webhook memindai seluruh isi koleksi (*full collection scan*) dan memakan banyak read unit (4 KiB/unit). Buat index berikut di **Firebase Console → Firestore Database → Indexes**:

| Collection | Field | Order | Kegunaan |
| :--- | :--- | :--- | :--- |
| `tasks` | `email_thread_id` | Ascending | Cek duplikat & pencarian `#Done#` |
| `tasks` | `display_id` | Ascending | Pencarian `#parent_task#` |
| `tasks` | `created_at` | Descending | Daftar task terbaru |
| `tasks` | `requestor` + `division` | Ascending | Auto-fill divisi dari riwayat requestor |
| `users` | `email` | Ascending | Fallback lookup nama user |
| `activity_log` | `task_id` | Ascending | Riwayat aktivitas task & Berita Acara |
| `activity_log` | `created_at` | Descending | Audit Log global |
| `notifications` | `recipient` | Ascending | Notifikasi per user |
| `berita_acara` | `updated_at` | Descending | Daftar Berita Acara terbaru |
| `comments` | `task_id` | Ascending | Komentar pada detail task |
| `attachments` | `task_id` | Ascending | Lampiran pada detail task & klaim |
| `task_links` | `source_task_id` | Ascending | Relasi antar-task (source) |
| `task_links` | `target_task_id` | Ascending | Relasi antar-task (target) |
| `data_list_link` | `clickCount` | Descending | Widget Top 10 Links |

*(Jika ada thread yang diberi label `IC-Task-Error` karena gagal 3× berturut-turut, periksa log GAS lalu lepas label tersebut bila ingin dicoba ulang.)*

## Validasi Flow System
Dengan ini:
1. Jika Budi email, lalu Tono membalas, task tidak akan terbentuk karena belum dibaca GAS (tidak ada `#task#`).
2. Jika Reva me-_reply_ dengan kode `#task#Buatkan...`:
   - GAS terpicu pada siklus berikutnya.
   - Task terbentuk lengkap dengan metadata email (`email_thread_id`, `email_subject`, `email_from`, `email_to`, `email_cc`) dan GAS menandai Thread dengan label `IC-Task-Created` agar tidak diproses ulang.
   - Di Server Aplikasi:
     - Di-cek apakah `email_thread_id` sudah ada. Jika ada, di-*drop* atau di-_skip_ agar **tidak pernah Duplicate**.
     - Di-cek _request_ dari Budi apakah _Division_-nya terekam sebelumnya di database. Jika ya, akan diterapkan.
     - Dibuatkan `display_id` nomor increment otomatis selanjutnya (Contoh `IC-00389`).
3. **Reply All Saat Task Di-assign atau Manual dari Detail Task**:
   - Ketika **Assignee** diisi/diubah (dari modal edit task maupun dropdown list) pada task yang berasal dari email, aplikasi otomatis memunculkan **Pop-up Konfirmasi Reply All** berisi detail **Sub Email**, **To** (`From` asli), **CC** (`To` asli + `CC` asli khusus domain `@sirclo.com` — email di luar `@sirclo.com` otomatis di-takeout), dan template HTML **Update Progress Request** (lengkap dengan tabel detail tiket & tombol **Lihat Dashboard**).
   - Di dalam form detail task (di bawah input **Assignee**), kolom **Email** pada tabel task (sebelum kolom **Assignee**), dan kartu pada tampilan **Board** tersedia tombol **Reply All** manual.
   - Pastikan **Google Apps Script Web App (`google-apps-script/code.gs`)** sudah di-deploy ulang dengan versi terbaru yang memiliki handler `replyAllEmail` (menggunakan `message.reply()` + filter CC khusus `@sirclo.com` dan fallback otomatis ke `MailApp.sendEmail`).
4. **Update Status ke `DONE` Otomatis via `#Done#`**:
   - Jika pada thread email yang sudah memiliki `#task#` (berlabel `IC-Task-Created`) terdapat balasan berisi `#Done#`, GAS membaca isi pesan non-kutipan (*non-quoted body*), mengidentifikasi pengirim pertama yang menuliskan `#Done#`, lalu mengirim `action: "mark_done"` ke webhook dengan `email_thread_id` dan `done_by_email`.
   - Webhook mencari task terkait berdasarkan `email_thread_id`. Jika status task saat ini sudah **`CLOSED`**, status **tidak diubah** (tetap `CLOSED`) dan thread tetap diberi label `IC-Task-Done`. Untuk status lainnya (`TODO`, `IN_PROGRESS`, `REVIEW`), `status` diubah menjadi `DONE`, dan apabila `assignee` masih kosong maka otomatis diisi menggunakan nama user jika email pengirim `#Done#` terdaftar pada koleksi **Users** aplikasi.
   - Perubahan dicatat di **Activity Log** task tanpa mengirim email otomatis, lalu thread Gmail diberi label `IC-Task-Done` agar tidak diproses ulang. Jika task tidak ditemukan setelah 3× percobaan berturut-turut, thread diberi label `IC-Task-Error` untuk mencegah pemborosan kuota Firestore.

### Opsi B: Menggunakan Sistem User Baru (Akun Layanan)
Langkah ini cukup rapi tetapi membutuhkan akun (dan berpotensi biaya lisensi Workspace) tambahan:
1. Buat _User Akun Google Workspace Baru_, contoh: `task-bot@sirclo.com`.
2. Masukkan akun tersebut (sebagai Member) ke dalam email grup `inventorycontrol@sirclo.com`.
3. Login ke Gmail menggunakan `task-bot@sirclo.com`, buka Google Apps Script, lalu lakukan _setup_ yang persis sama.
Hal ini memastikan pengecekan email murni berjalan di akun 'bot' secara transparan tanpa mengganggu atau bergantung pada email pribadi anggota tim manapun. Karena email yang dikirim ke `inventorycontrol@...` juga akan sampai ke inbox si Bot.
