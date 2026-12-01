/**
 * Meeting Management, Real-Time Meeting Room, Consent-Based Audio Transcription,
 * AI-Generated Minutes of Meeting (MoM), Meeting History & PDF Export.
 */
import { jsPDF } from 'jspdf';
import { UI } from './common.js';
import { API } from './api.js';
import { db, doc, getDoc } from './firebase.js';

let activeMeetContainer = null;
let activeSession = null;

let activeTab = 'upcoming'; // 'upcoming' | 'ongoing' | 'completed' | 'history'
let selectedMeetingId = null; // null = list view, string = room/details view
let historySearch = '';

let cachedDirectory = [];
let cachedMeetings = [];
let roomState = null; // { meeting, participants, messages, transcripts, mom }

let directoryUnsub = null;
let meetingsUnsub = null;
let roomUnsub = null;

const autoMomAttemptedIds = new Set();

/* ---------------- Local Audio Recording & Transcription State ---------------- */
const audioRec = {
  status: 'idle', // 'idle' | 'recording' | 'transcribing'
  meetingId: null,
  mediaRecorder: null,
  micStream: null,
  displayStream: null,
  audioContext: null,
  combinedStream: null,
  chunks: [],
  startedAt: 0,
  timerInterval: null,
  mimeType: 'audio/webm',
  includeTabAudio: false,
  speechRec: null,
  livePreviewText: ''
};

function formatTimer(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
}

function stopMediaTracks(stream) {
  if (!stream) return;
  stream.getTracks().forEach((t) => {
    try {
      t.stop();
    } catch (_e) {
      // ignore
    }
  });
}

function cleanupAudioRecorderResources() {
  if (audioRec.timerInterval) {
    clearInterval(audioRec.timerInterval);
    audioRec.timerInterval = null;
  }
  if (audioRec.speechRec) {
    try {
      audioRec.speechRec.stop();
    } catch (_e) {
      // ignore
    }
    audioRec.speechRec = null;
  }
  stopMediaTracks(audioRec.micStream);
  stopMediaTracks(audioRec.displayStream);
  stopMediaTracks(audioRec.combinedStream);
  if (audioRec.audioContext && typeof audioRec.audioContext.close === 'function') {
    audioRec.audioContext.close().catch(() => {});
  }
  audioRec.micStream = null;
  audioRec.displayStream = null;
  audioRec.combinedStream = null;
  audioRec.audioContext = null;
  audioRec.mediaRecorder = null;
}

function pickAudioMimeType() {
  if (typeof window.MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg'
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (
      typeof window.MediaRecorder.isTypeSupported !== 'function' ||
      window.MediaRecorder.isTypeSupported(candidates[i])
    ) {
      return candidates[i];
    }
  }
  return '';
}

function startLiveCaptionPreview() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return;
  try {
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    audioRec.livePreviewText = '';
    rec.onresult = function (event) {
      let text = '';
      for (let i = Math.max(0, event.results.length - 4); i < event.results.length; i++) {
        text += event.results[i][0].transcript + ' ';
      }
      audioRec.livePreviewText = text.trim();
      const previewEl = activeMeetContainer && activeMeetContainer.querySelector('#meet-live-caption-preview');
      if (previewEl) {
        previewEl.textContent = audioRec.livePreviewText || 'Listening...';
      }
    };
    rec.onerror = function () {
      // Optional preview only; Gemini transcribes the actual audio
    };
    rec.start();
    audioRec.speechRec = rec;
  } catch (_err) {
    audioRec.speechRec = null;
  }
}

function updateAudioTimerDom() {
  if (!activeMeetContainer) return;
  const timerEl = activeMeetContainer.querySelector('#meet-rec-timer');
  if (timerEl && audioRec.status === 'recording') {
    timerEl.textContent = formatTimer(Date.now() - audioRec.startedAt);
  }
}

async function beginConsentApprovedRecording(meeting) {
  if (audioRec.status !== 'idle') return;
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    UI.showToast('Audio recording is not supported in this browser.', 'error');
    return;
  }
  if (typeof window.MediaRecorder === 'undefined') {
    UI.showToast('MediaRecorder is not supported in this browser.', 'error');
    return;
  }

  let micStream;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    UI.showToast(
      err && err.name === 'NotAllowedError'
        ? 'Microphone permission is required to record meeting conversation.'
        : (err && err.message) || 'Could not access microphone.',
      'error'
    );
    return;
  }

  let displayStream = null;
  let audioContext = null;
  let combinedStream = micStream;

  if (
    audioRec.includeTabAudio &&
    navigator.mediaDevices.getDisplayMedia &&
    (window.AudioContext || window.webkitAudioContext)
  ) {
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 5 },
        audio: true
      });
      const displayAudio = displayStream.getAudioTracks();
      const micAudio = micStream.getAudioTracks();
      if (displayAudio.length > 0 && micAudio.length > 0) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        audioContext = new AudioCtx();
        const dest = audioContext.createMediaStreamDestination();
        audioContext.createMediaStreamSource(new MediaStream(displayAudio)).connect(dest);
        audioContext.createMediaStreamSource(new MediaStream(micAudio)).connect(dest);
        combinedStream = dest.stream;
      }
    } catch (_err) {
      // User skipped tab audio; continue cleanly with microphone audio
      displayStream = null;
    }
  }

  const mimeType = pickAudioMimeType();
  let mediaRecorder;
  try {
    const opts = mimeType
      ? { mimeType, audioBitsPerSecond: 32000 }
      : { audioBitsPerSecond: 32000 };
    mediaRecorder = new MediaRecorder(combinedStream, opts);
  } catch (err) {
    stopMediaTracks(micStream);
    stopMediaTracks(displayStream);
    UI.showToast((err && err.message) || 'Could not initialize audio recorder.', 'error');
    return;
  }

  audioRec.meetingId = meeting.id;
  audioRec.micStream = micStream;
  audioRec.displayStream = displayStream;
  audioRec.audioContext = audioContext;
  audioRec.combinedStream = combinedStream;
  audioRec.mediaRecorder = mediaRecorder;
  audioRec.chunks = [];
  audioRec.mimeType = mediaRecorder.mimeType || mimeType || 'audio/webm';
  audioRec.startedAt = Date.now();
  audioRec.status = 'recording';
  audioRec.livePreviewText = '';

  mediaRecorder.ondataavailable = function (event) {
    if (event.data && event.data.size > 0) {
      audioRec.chunks.push(event.data);
    }
  };

  try {
    await API.startMeetingRecording(meeting.id, activeSession);
  } catch (err) {
    cleanupAudioRecorderResources();
    audioRec.status = 'idle';
    audioRec.meetingId = null;
    UI.showToast(err.message || 'Could not notify participants of recording start.', 'error');
    return;
  }

  mediaRecorder.start(1000);
  startLiveCaptionPreview();
  audioRec.timerInterval = setInterval(updateAudioTimerDom, 500);
  renderCurrentMeetScreen();
  UI.showToast('Recording started. Participants have been notified.', 'info');
}

function stopAndTranscribeCurrentRecording() {
  return new Promise((resolve) => {
    if (audioRec.status !== 'recording' || !audioRec.mediaRecorder) {
      resolve({ saved: false });
      return;
    }

    const recorder = audioRec.mediaRecorder;
    const targetMeetingId = audioRec.meetingId;
    const startedAt = audioRec.startedAt;
    const mimeType = audioRec.mimeType || 'audio/webm';

    audioRec.status = 'transcribing';
    renderCurrentMeetScreen();

    recorder.onstop = async function () {
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const blob = new Blob(audioRec.chunks, { type: mimeType });
      audioRec.chunks = [];
      cleanupAudioRecorderResources();

      let result = { saved: false };
      try {
        await API.stopMeetingRecording(targetMeetingId, activeSession);
      } catch (_err) {
        // Non-fatal
      }

      if (blob.size > 0) {
        try {
          result = await API.transcribeAndSaveSegment(targetMeetingId, blob, durationSec, activeSession);
          if (result.saved) {
            UI.showToast('Conversation transcribed and saved to meeting transcript.', 'success');
          } else if (result.emptySpeech) {
            UI.showToast('Recording stopped. No clear spoken words were detected.', 'info');
          }
        } catch (err) {
          UI.showToast(err.message || 'Audio transcription failed.', 'error');
        }
      }

      audioRec.status = 'idle';
      audioRec.meetingId = null;
      audioRec.livePreviewText = '';
      renderCurrentMeetScreen();
      resolve(result);
    };

    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupAudioRecorderResources();
      audioRec.status = 'idle';
      audioRec.meetingId = null;
      resolve({ saved: false });
    }
  });
}

function openRecordingConsentModal(meeting) {
  UI.openModal({
    title: 'Start Recording & Transcription',
    size: 'sm',
    bodyHtml:
      '<div class="form-info-box">' +
        '<strong>Participant Consent Notice:</strong> Starting recording will immediately display a live recording notice and post a system announcement in the meeting room so all participants are informed.' +
      '</div>' +
      '<p style="font-size:0.875rem; color:var(--text-secondary); margin-bottom:14px;">' +
        'Spoken audio will be transcribed verbatim via Speech-to-Text when you click <strong>Stop Recording</strong> (or leave/end the meeting) and used strictly to generate the Minutes of Meeting (MoM).' +
      '</p>' +
      '<label class="meet-mic-toggle">' +
        '<input type="checkbox" id="consent-tab-audio-check"' + (audioRec.includeTabAudio ? ' checked' : '') + '>' +
        '<span>Also capture shared tab / system audio (for online calls)</span>' +
      '</label>',
    footerHtml:
      '<button type="button" class="btn btn-secondary" id="rec-consent-cancel">Cancel</button>' +
      '<button type="button" class="btn btn-primary" id="rec-consent-confirm">Inform Participants &amp; Start Recording</button>',
    onMount: function (overlay) {
      const tabCheck = overlay.querySelector('#consent-tab-audio-check');
      if (tabCheck) {
        tabCheck.addEventListener('change', function () {
          audioRec.includeTabAudio = tabCheck.checked;
        });
      }
      overlay.querySelector('#rec-consent-cancel').addEventListener('click', UI.closeModal);
      overlay.querySelector('#rec-consent-confirm').addEventListener('click', function () {
        UI.closeModal();
        beginConsentApprovedRecording(meeting);
      });
    }
  });
}

/* ---------------- PDF Export ---------------- */
function exportMomToPdf(meeting, mom) {
  if (!mom) {
    UI.showToast('No Minutes of Meeting (MoM) available to export.', 'error');
    return;
  }

  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 44;
  const maxWidth = pageWidth - margin * 2;
  let y = 52;

  function ensureSpace(neededHeight) {
    if (y + neededHeight > pageHeight - 48) {
      pdf.addPage();
      y = 50;
    }
  }

  function addHeading(text) {
    ensureSpace(26);
    y += 8;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11);
    pdf.setTextColor(37, 99, 235);
    pdf.text(String(text), margin, y);
    y += 14;
    pdf.setTextColor(15, 23, 42);
  }

  function addParagraph(text, boldPrefix) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10);
    const fullText = boldPrefix ? `${boldPrefix}: ${text}` : String(text || 'Not discussed');
    const lines = pdf.splitTextToSize(fullText, maxWidth);
    lines.forEach((line) => {
      ensureSpace(14);
      pdf.text(line, margin, y);
      y += 14;
    });
  }

  function addBullets(items) {
    const list = Array.isArray(items) && items.length > 0 ? items : ['Not discussed'];
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10);
    list.forEach((item) => {
      const lines = pdf.splitTextToSize(`• ${String(item || 'Not discussed')}`, maxWidth - 10);
      lines.forEach((line, idx) => {
        ensureSpace(14);
        pdf.text(line, idx === 0 ? margin + 4 : margin + 12, y);
        y += 14;
      });
    });
  }

  // Header Banner
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  pdf.setTextColor(100, 116, 139);
  pdf.text('SPACEMAN TASKFLOW — MINUTES OF MEETING (MoM)', margin, y);
  y += 18;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(17);
  pdf.setTextColor(15, 23, 42);
  const titleLines = pdf.splitTextToSize(mom.meetingTitle || meeting.title || 'Meeting', maxWidth);
  titleLines.forEach((line) => {
    pdf.text(line, margin, y);
    y += 20;
  });

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9.5);
  pdf.setTextColor(71, 85, 105);
  pdf.text(
    `Meeting ID: ${meeting.meetingCode || meeting.id}   |   Type: ${meeting.meetingType || 'Online'}   |   Status: ${meeting.status || 'Completed'}`,
    margin,
    y
  );
  y += 12;
  pdf.setDrawColor(226, 232, 240);
  pdf.line(margin, y, pageWidth - margin, y);
  y += 16;

  addHeading('1. Meeting Details');
  addParagraph(mom.meetingTitle || meeting.title, 'Meeting Title');
  addParagraph(mom.meetingDateTime || `${meeting.meetingDate} ${meeting.startTime}`, 'Date & Time');
  addParagraph((mom.participants || meeting.participantNames || []).join(', ') || 'Not listed', 'Participants');
  addParagraph(mom.agenda || meeting.agenda || 'Not discussed', 'Meeting Agenda');

  addHeading('2. Meeting Summary');
  addParagraph(mom.meetingSummary || 'Not discussed');

  addHeading('3. Key Discussion Points');
  addBullets(mom.keyDiscussionPoints);

  addHeading('4. Important Decisions Made');
  addBullets(mom.importantDecisions);

  addHeading('5. Suggestions & Ideas Raised (Non-binding)');
  addBullets(mom.suggestions);

  addHeading('6. Action Items & Responsible Persons');
  if (Array.isArray(mom.actionItems) && mom.actionItems.length > 0) {
    mom.actionItems.forEach((act, idx) => {
      addParagraph(
        `${act.item} — Responsible: ${act.responsiblePerson || 'Not discussed'} | Deadline: ${act.deadline || 'Not discussed'}`,
        `Action ${idx + 1}`
      );
    });
  } else {
    addParagraph('Not discussed');
  }

  addHeading('7. Deadlines');
  addBullets(mom.deadlines);

  addHeading('8. Next Meeting Date');
  addParagraph(mom.nextMeetingDate || 'Not discussed');

  const safeName =
    (mom.meetingTitle || meeting.meetingCode || 'meeting-mom')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-|-$/g, '') || 'meeting-mom';
  pdf.save(`${safeName}-mom.pdf`);
  UI.showToast('MoM PDF downloaded.', 'success');
}

async function downloadMeetingPdfById(meeting) {
  try {
    const momSnap = await getDoc(doc(db, 'meetings', meeting.id, 'mom', 'latest'));
    if (!momSnap.exists()) {
      UI.showToast('No generated MoM is available for this meeting yet.', 'info');
      return;
    }
    const d = momSnap.data();
    exportMomToPdf(meeting, {
      ...d,
      meetingId: meeting.id
    });
  } catch (err) {
    UI.showToast((err && err.message) || 'Could not download MoM PDF.', 'error');
  }
}

/* ---------------- Create / Edit Meeting Modal ---------------- */
function openMeetingFormModal(existingMeeting) {
  const isEdit = Boolean(existingMeeting);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date();
  const defaultTime =
    String(now.getHours()).padStart(2, '0') + ':' + String(Math.floor(now.getMinutes() / 15) * 15).padStart(2, '0');

  const selectedSet = new Set(
    isEdit && Array.isArray(existingMeeting.participantIds)
      ? existingMeeting.participantIds
      : activeSession && activeSession.uid
        ? [activeSession.uid]
        : []
  );

  // Merge directory members with current user if directory sync hasn't arrived yet
  const membersList = [...cachedDirectory];
  if (activeSession && activeSession.uid && !membersList.some((m) => m.uid === activeSession.uid)) {
    membersList.unshift({
      uid: activeSession.uid,
      name: activeSession.name,
      role: activeSession.role,
      designation: activeSession.designation || UI.formatRoleLabel(activeSession.role)
    });
  }

  function renderParticipantCheckboxes(filterText) {
    const q = String(filterText || '').trim().toLowerCase();
    const filtered = membersList.filter(function (m) {
      return (
        !q ||
        (m.name || '').toLowerCase().includes(q) ||
        (m.role || '').toLowerCase().includes(q) ||
        (m.designation || '').toLowerCase().includes(q)
      );
    });
    if (filtered.length === 0) {
      return '<div style="padding:12px; color:var(--text-muted); font-size:0.8125rem;">No matching team members found.</div>';
    }
    return filtered
      .map(function (m) {
        const isCreator = activeSession && m.uid === activeSession.uid;
        const isChecked = selectedSet.has(m.uid) || isCreator;
        const roleLabel = UI.formatRoleLabel(m.role);
        const roleCls = UI.isAdminRole(m.role) ? 'status-in-progress' : 'status-to-do';
        return (
          '<label class="meet-participant-option">' +
            '<input type="checkbox" class="meet-part-checkbox" value="' + UI.escapeHtml(m.uid) + '"' +
              (isChecked ? ' checked' : '') +
              (isCreator ? ' disabled' : '') +
            '>' +
            '<span class="meet-participant-info">' +
              '<span class="meet-participant-name">' + UI.escapeHtml(m.name) + (isCreator ? ' (You)' : '') + '</span>' +
              '<span class="meet-participant-sub">' + UI.escapeHtml(m.designation || roleLabel) + '</span>' +
            '</span>' +
            '<span class="badge ' + roleCls + '">' + UI.escapeHtml(roleLabel) + '</span>' +
          '</label>'
        );
      })
      .join('');
  }

  const initType = isEdit ? existingMeeting.meetingType : 'Online';

  const bodyHtml =
    '<form id="meeting-modal-form">' +
      '<div id="meeting-form-error" class="form-error-box hidden"></div>' +
      '<div class="form-grid">' +
        '<div class="form-group full-width">' +
          '<label class="form-label" for="mtg-title">Meeting Title<span class="required-mark">*</span></label>' +
          '<input type="text" id="mtg-title" class="form-control" placeholder="e.g. Weekly Project Review" value="' + UI.escapeHtml(isEdit ? existingMeeting.title : '') + '" required>' +
        '</div>' +
        '<div class="form-group full-width">' +
          '<label class="form-label" for="mtg-agenda">Meeting Description / Agenda</label>' +
          '<textarea id="mtg-agenda" class="form-control" placeholder="Outline the goals, topics, and key agenda items...">' + UI.escapeHtml(isEdit ? existingMeeting.agenda : '') + '</textarea>' +
        '</div>' +
        '<div class="form-group">' +
          '<label class="form-label" for="mtg-date">Meeting Date<span class="required-mark">*</span></label>' +
          '<input type="date" id="mtg-date" class="form-control" value="' + UI.escapeHtml(isEdit ? existingMeeting.meetingDate : today) + '" required>' +
        '</div>' +
        '<div class="form-group">' +
          '<label class="form-label" for="mtg-time">Start Time<span class="required-mark">*</span></label>' +
          '<input type="time" id="mtg-time" class="form-control" value="' + UI.escapeHtml(isEdit ? existingMeeting.startTime : defaultTime) + '" required>' +
        '</div>' +
        '<div class="form-group">' +
          '<label class="form-label" for="mtg-type">Meeting Type<span class="required-mark">*</span></label>' +
          '<select id="mtg-type" class="form-control">' +
            '<option value="Online"' + (initType === 'Online' ? ' selected' : '') + '>Online</option>' +
            '<option value="In-person"' + (initType === 'In-person' ? ' selected' : '') + '>In-person</option>' +
          '</select>' +
        '</div>' +
        '<div class="form-group" id="mtg-url-group">' +
          '<label class="form-label" for="mtg-url">External Video Link (Optional)</label>' +
          '<input type="url" id="mtg-url" class="form-control" placeholder="https://meet.google.com/..." value="' + UI.escapeHtml(isEdit ? existingMeeting.meetUrl : '') + '">' +
        '</div>' +
        '<div class="form-group full-width">' +
          '<div class="meet-picker-header">' +
            '<label class="form-label">Meeting Participants (Admins &amp; Employees)</label>' +
            '<div class="meet-picker-actions">' +
              '<button type="button" class="btn btn-ghost btn-sm" id="mtg-select-all">Select All</button>' +
              '<button type="button" class="btn btn-ghost btn-sm" id="mtg-clear-all">Clear</button>' +
            '</div>' +
          '</div>' +
          '<input type="search" id="mtg-part-search" class="form-control" placeholder="Search employees or admins..." style="margin-bottom:8px;">' +
          '<div id="mtg-part-list" class="meet-participant-picker">' + renderParticipantCheckboxes('') + '</div>' +
        '</div>' +
      '</div>' +
    '</form>';

  const footerHtml =
    '<button type="button" class="btn btn-secondary" id="mtg-modal-cancel">Cancel</button>' +
    '<button type="submit" form="meeting-modal-form" class="btn btn-primary">' +
      (isEdit ? 'Save Changes' : 'Create Meeting') +
    '</button>';

  UI.openModal({
    title: isEdit ? `Edit Meeting (${existingMeeting.meetingCode})` : 'Create New Meeting',
    bodyHtml,
    footerHtml,
    onMount: function (overlay) {
      const form = overlay.querySelector('#meeting-modal-form');
      const errBox = overlay.querySelector('#meeting-form-error');
      const typeSel = overlay.querySelector('#mtg-type');
      const urlGroup = overlay.querySelector('#mtg-url-group');
      const partSearch = overlay.querySelector('#mtg-part-search');
      const partList = overlay.querySelector('#mtg-part-list');
      const submitBtn = overlay.querySelector('button[type="submit"]');

      function syncUrlField() {
        if (urlGroup) {
          urlGroup.style.display = typeSel.value === 'Online' ? 'flex' : 'none';
        }
      }
      syncUrlField();
      typeSel.addEventListener('change', syncUrlField);

      function bindCheckboxEvents() {
        const boxes = partList.querySelectorAll('.meet-part-checkbox');
        for (let i = 0; i < boxes.length; i++) {
          boxes[i].addEventListener('change', function (e) {
            const uid = e.target.value;
            if (e.target.checked) selectedSet.add(uid);
            else selectedSet.delete(uid);
          });
        }
      }
      bindCheckboxEvents();

      partSearch.addEventListener('input', function () {
        partList.innerHTML = renderParticipantCheckboxes(partSearch.value);
        bindCheckboxEvents();
      });

      overlay.querySelector('#mtg-select-all').addEventListener('click', function () {
        membersList.forEach((m) => selectedSet.add(m.uid));
        partList.innerHTML = renderParticipantCheckboxes(partSearch.value);
        bindCheckboxEvents();
      });

      overlay.querySelector('#mtg-clear-all').addEventListener('click', function () {
        selectedSet.clear();
        if (activeSession && activeSession.uid) selectedSet.add(activeSession.uid);
        partList.innerHTML = renderParticipantCheckboxes(partSearch.value);
        bindCheckboxEvents();
      });

      overlay.querySelector('#mtg-modal-cancel').addEventListener('click', UI.closeModal);

      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        errBox.classList.add('hidden');

        const title = overlay.querySelector('#mtg-title').value.trim();
        const agenda = overlay.querySelector('#mtg-agenda').value.trim();
        const meetingDate = overlay.querySelector('#mtg-date').value;
        const startTime = overlay.querySelector('#mtg-time').value;
        const meetingType = typeSel.value;
        const meetUrl = overlay.querySelector('#mtg-url').value.trim();
        const participantIds = Array.from(selectedSet);

        if (!title || !meetingDate || !startTime) {
          errBox.textContent = 'Please enter Meeting Title, Date, and Start Time.';
          errBox.classList.remove('hidden');
          return;
        }

        if (submitBtn) submitBtn.disabled = true;
        try {
          if (isEdit) {
            await API.updateMeeting(
              existingMeeting.id,
              { title, agenda, meetingDate, startTime, meetingType, meetUrl, participantIds },
              membersList,
              activeSession
            );
            UI.closeModal();
            UI.showToast('Meeting updated.', 'success');
          } else {
            const created = await API.createMeeting(
              { title, agenda, meetingDate, startTime, meetingType, meetUrl, participantIds },
              membersList,
              activeSession
            );
            UI.closeModal();
            UI.showToast(`Meeting created (${created.meetingCode}). Opening meeting room...`, 'success');
            openMeetingRoomView(created.id);
          }
        } catch (err) {
          errBox.textContent = UI.formatActionErrorMessage(err, 'Could not save meeting.');
          errBox.classList.remove('hidden');
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }
  });
}

/* ---------------- Meeting List & Tabs View ---------------- */
function renderStatusBadge(status) {
  if (status === 'Ongoing') {
    return '<span class="badge status-in-progress"><span class="status-dot"></span><span>Ongoing</span></span>';
  }
  if (status === 'Completed') {
    return '<span class="badge status-completed"><span class="status-dot"></span><span>Completed</span></span>';
  }
  return '<span class="badge status-to-do"><span class="status-dot"></span><span>Upcoming</span></span>';
}

function renderMeetingListCard(mtg, isHistoryTab) {
  const isCreatorOrAdmin =
    activeSession && (UI.isAdminRole(activeSession.role) || mtg.createdBy === activeSession.uid);
  const participantsLabel =
    mtg.participantNames && mtg.participantNames.length > 0
      ? mtg.participantNames.join(', ')
      : mtg.createdByName || 'Participants';

  const typeBadge =
    mtg.meetingType === 'In-person'
      ? '<span class="badge priority-badge priority-medium">In-person</span>'
      : '<span class="badge priority-badge priority-low">Online</span>';

  let actionsHtml = '';
  if (mtg.status === 'Completed') {
    actionsHtml =
      `<button type="button" class="btn btn-primary btn-sm mtg-enter-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}">View MoM</button>` +
      (mtg.momStatus === 'generated'
        ? `<button type="button" class="btn btn-secondary btn-sm mtg-pdf-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}">Download PDF</button>`
        : '') +
      `<button type="button" class="btn btn-secondary btn-sm mtg-regen-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}">Regenerate MoM</button>` +
      (isCreatorOrAdmin
        ? `<button type="button" class="btn-icon-square is-danger mtg-delete-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}" title="Delete meeting" aria-label="Delete meeting">` +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>' +
          '</button>'
        : '');
  } else {
    const inRoom = activeSession && mtg.activeParticipantIds.includes(activeSession.uid);
    actionsHtml =
      `<button type="button" class="btn btn-primary btn-sm mtg-enter-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}">${inRoom ? 'Return to Room' : 'Enter Meeting Room'}</button>` +
      (isCreatorOrAdmin
        ? `<button type="button" class="btn btn-secondary btn-sm mtg-edit-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}">Edit</button>` +
          `<button type="button" class="btn-icon-square is-danger mtg-delete-btn" data-mtg-id="${UI.escapeHtml(mtg.id)}" title="Delete meeting" aria-label="Delete meeting">` +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>' +
          '</button>'
        : '');
  }

  let momNote = '';
  if (mtg.status === 'Completed') {
    if (mtg.momStatus === 'generated') {
      momNote = '<span class="badge status-completed">MoM Ready</span>';
    } else if (mtg.momStatus === 'generating') {
      momNote = '<span class="badge status-in-progress">Generating MoM...</span>';
    } else if (mtg.momStatus === 'unavailable') {
      momNote = '<span class="badge status-to-do">No Transcript Captured</span>';
    } else if (mtg.momStatus === 'error') {
      momNote = '<span class="badge status-blocked">MoM Error</span>';
    }
  }

  return (
    `<article class="meet-card${isHistoryTab ? ' is-history' : ''}">` +
      '<div class="meet-card-main">' +
        '<div class="meet-card-title-row">' +
          `<span class="meet-card-title">${UI.escapeHtml(mtg.title)}</span>` +
          `<span class="mono meet-code-tag">${UI.escapeHtml(mtg.meetingCode)}</span>` +
          renderStatusBadge(mtg.status) +
          typeBadge +
          momNote +
        '</div>' +
        '<div class="meet-card-meta">' +
          `<span><strong>Date:</strong> ${UI.escapeHtml(UI.formatDate(mtg.meetingDate))} at ${UI.escapeHtml(mtg.startTime)}</span>` +
          '<span aria-hidden="true">&middot;</span>' +
          `<span><strong>Participants:</strong> ${UI.escapeHtml(participantsLabel)}</span>` +
          (mtg.status === 'Ongoing'
            ? `<span aria-hidden="true">&middot;</span><span><strong>In Room:</strong> ${mtg.activeParticipantIds.length}</span>`
            : '') +
        '</div>' +
        (mtg.agenda
          ? `<div class="meet-card-notes"><strong>Agenda:</strong> ${UI.escapeHtml(mtg.agenda)}</div>`
          : '') +
      '</div>' +
      `<div class="meet-card-actions">${actionsHtml}</div>` +
    '</article>'
  );
}

function renderMeetingsOverview(container) {
  const upcoming = cachedMeetings.filter((m) => m.status === 'Upcoming');
  const ongoing = cachedMeetings.filter((m) => m.status === 'Ongoing');
  const completed = cachedMeetings.filter((m) => m.status === 'Completed');

  let listToShow = upcoming;
  let emptyTitle = 'No upcoming meetings';
  let emptyDesc = 'Click "Create Meeting" to schedule a meeting and invite team members.';

  if (activeTab === 'ongoing') {
    listToShow = ongoing;
    emptyTitle = 'No ongoing meetings right now';
    emptyDesc = 'Enter an upcoming meeting room and click Join Meeting to start a session.';
  } else if (activeTab === 'completed') {
    listToShow = completed;
    emptyTitle = 'No completed meetings yet';
    emptyDesc = 'Completed meetings and their generated Minutes of Meeting (MoM) will appear here.';
  } else if (activeTab === 'history') {
    const q = historySearch.trim().toLowerCase();
    listToShow = completed.filter((m) => {
      if (!q) return true;
      return (
        (m.title || '').toLowerCase().includes(q) ||
        (m.meetingCode || '').toLowerCase().includes(q) ||
        (m.participantNames || []).join(' ').toLowerCase().includes(q)
      );
    });
    emptyTitle = q ? 'No matching meetings in history' : 'Meeting History is empty';
    emptyDesc = q
      ? 'Try a different meeting title, ID, or participant name.'
      : 'Completed meetings, saved transcripts, and downloadable MoM PDFs will appear here.';
  }

  const listHtml =
    listToShow.length === 0
      ? UI.emptyStateHtml(
          emptyTitle,
          emptyDesc,
          activeTab === 'upcoming'
            ? '<button type="button" class="btn btn-primary" id="meet-empty-create-btn">+ Create Meeting</button>'
            : ''
        )
      : '<div class="meet-list">' +
          listToShow.map((m) => renderMeetingListCard(m, activeTab === 'history')).join('') +
        '</div>';

  container.innerHTML =
    '<div class="page-header">' +
      '<div>' +
        '<h1 class="page-title">Meet</h1>' +
        '<p class="page-subtitle">Schedule meetings, collaborate in rooms, capture transcripts, and generate Minutes of Meeting (MoM).</p>' +
      '</div>' +
      '<div class="page-actions">' +
        '<button type="button" id="meet-create-btn" class="btn btn-primary">+ Create Meeting</button>' +
      '</div>' +
    '</div>' +

    '<div class="meet-tabs-bar" role="tablist" aria-label="Meeting categories">' +
      `<button type="button" role="tab" class="meet-tab-btn${activeTab === 'upcoming' ? ' is-active' : ''}" data-tab="upcoming">Upcoming Meetings <span class="nav-count">${upcoming.length}</span></button>` +
      `<button type="button" role="tab" class="meet-tab-btn${activeTab === 'ongoing' ? ' is-active' : ''}" data-tab="ongoing">Ongoing Meetings <span class="nav-count">${ongoing.length}</span></button>` +
      `<button type="button" role="tab" class="meet-tab-btn${activeTab === 'completed' ? ' is-active' : ''}" data-tab="completed">Completed Meetings <span class="nav-count">${completed.length}</span></button>` +
      `<button type="button" role="tab" class="meet-tab-btn${activeTab === 'history' ? ' is-active' : ''}" data-tab="history">Meeting History <span class="nav-count">${completed.length}</span></button>` +
    '</div>' +

    '<div class="panel">' +
      (activeTab === 'history'
        ? '<div class="toolbar">' +
            '<div class="toolbar-search">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>' +
              `<input type="search" id="meet-history-search" placeholder="Search completed meetings by title, ID, or participant..." value="${UI.escapeHtml(historySearch)}">` +
            '</div>' +
          '</div>'
        : '') +
      `<div class="panel-body">${listHtml}</div>` +
    '</div>';

  container.querySelector('#meet-create-btn').addEventListener('click', function () {
    openMeetingFormModal(null);
  });

  const emptyCreateBtn = container.querySelector('#meet-empty-create-btn');
  if (emptyCreateBtn) {
    emptyCreateBtn.addEventListener('click', function () {
      openMeetingFormModal(null);
    });
  }

  const tabBtns = container.querySelectorAll('.meet-tab-btn');
  for (let i = 0; i < tabBtns.length; i++) {
    tabBtns[i].addEventListener('click', function (e) {
      activeTab = e.currentTarget.getAttribute('data-tab') || 'upcoming';
      renderCurrentMeetScreen();
    });
  }

  const histSearch = container.querySelector('#meet-history-search');
  if (histSearch) {
    histSearch.addEventListener('input', function () {
      historySearch = histSearch.value;
      const caret = histSearch.selectionStart;
      renderMeetingsOverview(container);
      const nextInput = container.querySelector('#meet-history-search');
      if (nextInput) {
        nextInput.focus();
        if (caret !== null) nextInput.setSelectionRange(caret, caret);
      }
    });
  }

  const enterBtns = container.querySelectorAll('.mtg-enter-btn');
  for (let eIdx = 0; eIdx < enterBtns.length; eIdx++) {
    enterBtns[eIdx].addEventListener('click', function (e) {
      openMeetingRoomView(e.currentTarget.getAttribute('data-mtg-id'));
    });
  }

  const editBtns = container.querySelectorAll('.mtg-edit-btn');
  for (let edIdx = 0; edIdx < editBtns.length; edIdx++) {
    editBtns[edIdx].addEventListener('click', function (e) {
      const id = e.currentTarget.getAttribute('data-mtg-id');
      const m = cachedMeetings.find((item) => item.id === id);
      if (m) openMeetingFormModal(m);
    });
  }

  const pdfBtns = container.querySelectorAll('.mtg-pdf-btn');
  for (let pIdx = 0; pIdx < pdfBtns.length; pIdx++) {
    pdfBtns[pIdx].addEventListener('click', function (e) {
      const id = e.currentTarget.getAttribute('data-mtg-id');
      const m = cachedMeetings.find((item) => item.id === id);
      if (m) downloadMeetingPdfById(m);
    });
  }

  const regenBtns = container.querySelectorAll('.mtg-regen-btn');
  for (let rIdx = 0; rIdx < regenBtns.length; rIdx++) {
    regenBtns[rIdx].addEventListener('click', async function (e) {
      const btn = e.currentTarget;
      const id = btn.getAttribute('data-mtg-id');
      btn.disabled = true;
      btn.textContent = 'Generating...';
      try {
        const res = await API.generateAndSaveMeetingMom(id, activeSession);
        if (res.ok) {
          UI.showToast('Minutes of Meeting regenerated from saved transcript.', 'success');
          openMeetingRoomView(id);
        } else {
          UI.showToast(res.message || 'No meeting transcript is available.', 'info');
        }
      } catch (err) {
        UI.showToast(err.message || 'Could not regenerate MoM.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Regenerate MoM';
      }
    });
  }

  const delBtns = container.querySelectorAll('.mtg-delete-btn');
  for (let dIdx = 0; dIdx < delBtns.length; dIdx++) {
    delBtns[dIdx].addEventListener('click', function (e) {
      const id = e.currentTarget.getAttribute('data-mtg-id');
      const m = cachedMeetings.find((item) => item.id === id);
      if (!m) return;
      UI.confirmDialog({
        title: 'Delete Meeting',
        message: `Delete "${m.title}" (${m.meetingCode}) and all associated transcripts and MoM records?`,
        confirmLabel: 'Delete Meeting',
        confirmVariant: 'danger',
        onConfirm: async function () {
          try {
            await API.deleteMeeting(m.id);
            UI.showToast('Meeting deleted.', 'info');
          } catch (err) {
            UI.showToast(err.message || 'Could not delete meeting.', 'error');
          }
        }
      });
    });
  }
}

/* ---------------- Meeting Room & MoM Details View ---------------- */
function openMeetingRoomView(meetingId) {
  if (roomUnsub) {
    roomUnsub();
    roomUnsub = null;
  }
  selectedMeetingId = meetingId;
  roomState = null;

  roomUnsub = API.subscribeMeetingRoom(
    meetingId,
    function (data) {
      roomState = data;
      // Automatically trigger MoM generation once when meeting transitions to Completed
      if (
        data &&
        data.meeting &&
        data.meeting.status === 'Completed' &&
        data.meeting.momStatus === 'none' &&
        !data.mom &&
        !autoMomAttemptedIds.has(data.meeting.id)
      ) {
        autoMomAttemptedIds.add(data.meeting.id);
        API.generateAndSaveMeetingMom(data.meeting.id, activeSession).catch((err) => {
          console.warn('[TaskFlow] Auto MoM generation failed:', err);
        });
      }
      renderCurrentMeetScreen();
    },
    function (err) {
      if (activeMeetContainer) {
        activeMeetContainer.innerHTML =
          '<div class="panel"><div class="panel-body">' +
          UI.emptyStateHtml(
            'Unable to access meeting',
            (err && err.message) || 'You may not be an invited participant for this private meeting.',
            '<button type="button" class="btn btn-secondary" id="meet-err-back">Back to Meet</button>'
          ) +
          '</div></div>';
        const backBtn = activeMeetContainer.querySelector('#meet-err-back');
        if (backBtn) backBtn.addEventListener('click', closeMeetingRoomView);
      }
    }
  );

  renderCurrentMeetScreen();
}

function closeMeetingRoomView() {
  if (roomUnsub) {
    roomUnsub();
    roomUnsub = null;
  }
  selectedMeetingId = null;
  roomState = null;
  renderCurrentMeetScreen();
}

function renderMomSectionHtml(meeting, mom) {
  if (meeting.momStatus === 'generating') {
    return (
      '<div class="panel mom-panel" id="mom-section-panel">' +
        '<div class="panel-header">' +
          '<h2 class="panel-title">Minutes of Meeting (MoM)</h2>' +
          '<span class="badge status-in-progress">Generating from transcript...</span>' +
        '</div>' +
        '<div class="panel-body">' +
          UI.emptyStateHtml(
            'Analyzing recorded conversation...',
            'Generating structured Minutes of Meeting strictly from the saved transcript.'
          ) +
        '</div>' +
      '</div>'
    );
  }

  if (!mom) {
    const isUnavailable = meeting.momStatus === 'unavailable';
    const message =
      meeting.momError ||
      (isUnavailable
        ? 'Minutes of Meeting (MoM) cannot be generated because no meeting transcript is available.'
        : 'Minutes of Meeting (MoM) has not been generated yet.');
    return (
      '<div class="panel mom-panel" id="mom-section-panel">' +
        '<div class="panel-header">' +
          '<h2 class="panel-title">Minutes of Meeting (MoM)</h2>' +
          '<div class="table-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" id="room-regen-mom-btn">Generate / Regenerate MoM</button>' +
          '</div>' +
        '</div>' +
        '<div class="panel-body">' +
          `<div class="${meeting.momStatus === 'error' ? 'form-error-box' : 'form-info-box'}" style="margin-bottom:0;">` +
            UI.escapeHtml(message) +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderBullets(items) {
    const arr = Array.isArray(items) && items.length > 0 ? items : ['Not discussed'];
    return '<ul class="mom-bullet-list">' + arr.map((x) => `<li>${UI.escapeHtml(x)}</li>`).join('') + '</ul>';
  }

  const actionRows =
    Array.isArray(mom.actionItems) && mom.actionItems.length > 0
      ? '<div class="table-wrapper" style="border:1px solid var(--border-subtle); border-radius:var(--radius-md);"><table class="data-table"><thead><tr>' +
          '<th>Action Item</th><th>Person Responsible</th><th>Deadline</th>' +
        '</tr></thead><tbody>' +
        mom.actionItems
          .map(
            (a) =>
              '<tr>' +
                `<td>${UI.escapeHtml(a.item)}</td>` +
                `<td><strong>${UI.escapeHtml(a.responsiblePerson || 'Not discussed')}</strong></td>` +
                `<td class="mono">${UI.escapeHtml(a.deadline || 'Not discussed')}</td>` +
              '</tr>'
          )
          .join('') +
        '</tbody></table></div>'
      : '<p class="mom-not-discussed">Not discussed</p>';

  return (
    '<div class="panel mom-panel" id="mom-section-panel">' +
      '<div class="panel-header">' +
        '<div>' +
          '<h2 class="panel-title">Minutes of Meeting (MoM)</h2>' +
          `<div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">Generated from ${Number(mom.transcriptWordCount || 0)} recorded words${mom.generatedAt ? ' &middot; ' + UI.escapeHtml(UI.formatDateTime(mom.generatedAt)) : ''}</div>` +
        '</div>' +
        '<div class="table-actions">' +
          '<button type="button" class="btn btn-primary btn-sm" id="room-download-pdf-btn">Download PDF</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" id="room-regen-mom-btn">Regenerate MoM</button>' +
        '</div>' +
      '</div>' +
      '<div class="panel-body">' +
        '<div class="mom-meta-grid">' +
          '<div class="mom-meta-item"><div class="mom-label">1. Meeting Title</div><div class="mom-val">' + UI.escapeHtml(mom.meetingTitle || meeting.title) + '</div></div>' +
          '<div class="mom-meta-item"><div class="mom-label">2. Meeting Date &amp; Time</div><div class="mom-val">' + UI.escapeHtml(mom.meetingDateTime) + '</div></div>' +
          '<div class="mom-meta-item"><div class="mom-label">3. Participants</div><div class="mom-val">' + UI.escapeHtml((mom.participants || []).join(', ') || 'Not listed') + '</div></div>' +
          '<div class="mom-meta-item"><div class="mom-label">4. Meeting Agenda</div><div class="mom-val">' + UI.escapeHtml(mom.agenda || 'Not discussed') + '</div></div>' +
        '</div>' +

        '<div class="mom-section">' +
          '<h3 class="mom-section-heading">11. Meeting Summary</h3>' +
          `<p class="mom-summary-text">${UI.escapeHtml(mom.meetingSummary || 'Not discussed')}</p>` +
        '</div>' +

        '<div class="mom-two-col">' +
          '<div class="mom-section">' +
            '<h3 class="mom-section-heading">5. Key Discussion Points</h3>' +
            renderBullets(mom.keyDiscussionPoints) +
          '</div>' +
          '<div class="mom-section">' +
            '<h3 class="mom-section-heading">6. Important Decisions Made</h3>' +
            renderBullets(mom.importantDecisions) +
            '<h4 class="mom-sub-heading">Suggestions &amp; Proposals Raised (Non-binding)</h4>' +
            renderBullets(mom.suggestions) +
          '</div>' +
        '</div>' +

        '<div class="mom-section">' +
          '<h3 class="mom-section-heading">7 &amp; 8. Action Items &amp; Person Responsible</h3>' +
          actionRows +
        '</div>' +

        '<div class="mom-two-col">' +
          '<div class="mom-section">' +
            '<h3 class="mom-section-heading">9. Deadlines</h3>' +
            renderBullets(mom.deadlines) +
          '</div>' +
          '<div class="mom-section">' +
            '<h3 class="mom-section-heading">10. Next Meeting Date</h3>' +
            `<p class="mom-summary-text">${UI.escapeHtml(mom.nextMeetingDate || 'Not discussed')}</p>` +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>'
  );
}

function renderMeetingRoomScreen(container) {
  if (!roomState) {
    container.innerHTML =
      '<div class="panel"><div class="panel-body">' +
      UI.emptyStateHtml('Opening meeting room...', 'Connecting to live Cloud Firestore meeting session.') +
      '</div></div>';
    return;
  }

  const { meeting, participants, messages, transcripts, mom } = roomState;
  if (!meeting) {
    container.innerHTML =
      '<div class="panel"><div class="panel-body">' +
      UI.emptyStateHtml(
        'Meeting not found',
        'This meeting may have been deleted or you do not have permission to view it.',
        '<button type="button" class="btn btn-secondary" id="room-back-btn">Back to Meet</button>'
      ) +
      '</div></div>';
    container.querySelector('#room-back-btn').addEventListener('click', closeMeetingRoomView);
    return;
  }

  const isCompleted = meeting.status === 'Completed';
  const isInRoom = activeSession && meeting.activeParticipantIds.includes(activeSession.uid);
  const isInvited = activeSession && meeting.participantIds.includes(activeSession.uid);
  const canEnd =
    !isCompleted &&
    activeSession &&
    (UI.isAdminRole(activeSession.role) || meeting.createdBy === activeSession.uid || isInRoom);

  const isLocalRecording = audioRec.status === 'recording' && audioRec.meetingId === meeting.id;
  const isLocalTranscribing = audioRec.status === 'transcribing' && audioRec.meetingId === meeting.id;

  const participantMap = new Map();
  participants.forEach((p) => participantMap.set(p.uid, p));
  // Ensure every participantId shows up even if presence doc wasn't loaded
  meeting.participantIds.forEach((uid, idx) => {
    if (!participantMap.has(uid)) {
      participantMap.set(uid, {
        uid,
        name: meeting.participantNames[idx] || 'Participant',
        role: 'employee',
        designation: '',
        inRoom: meeting.activeParticipantIds.includes(uid),
        hasJoined: false
      });
    }
  });
  const rosterList = Array.from(participantMap.values());

  let topActionsHtml = '';
  if (!isCompleted) {
    if (!isInRoom && isInvited) {
      topActionsHtml += '<button type="button" class="btn btn-primary" id="room-join-btn">Join Meeting</button>';
    } else if (isInRoom) {
      topActionsHtml += '<button type="button" class="btn btn-secondary" id="room-leave-btn">Leave Meeting</button>';
    }
    if (canEnd) {
      topActionsHtml += '<button type="button" class="btn btn-danger" id="room-end-btn">End Meeting</button>';
    }
  } else {
    topActionsHtml += '<button type="button" class="btn btn-primary" id="room-view-mom-btn">View MoM</button>';
    if (mom) {
      topActionsHtml += '<button type="button" class="btn btn-secondary" id="room-top-pdf-btn">Download PDF</button>';
    }
    topActionsHtml += '<button type="button" class="btn btn-secondary" id="room-top-regen-btn">Regenerate MoM</button>';
  }

  const recordingBannerHtml =
    !isCompleted && (meeting.isRecording || isLocalRecording || isLocalTranscribing)
      ? '<div class="meet-recording-banner">' +
          '<div class="recorder-indicator">' +
            '<span class="recorder-dot" aria-hidden="true"></span>' +
            `<span>${isLocalTranscribing ? 'Transcribing spoken conversation via Speech-to-Text...' : UI.escapeHtml(meeting.recordingConsentMessage || 'Recording & Transcription Active — All participants informed.')}</span>` +
          '</div>' +
          `<span id="meet-rec-timer" class="recorder-timer">${isLocalRecording ? formatTimer(Date.now() - audioRec.startedAt) : ''}</span>` +
        '</div>'
      : '';

  const recordingControlsPanelHtml =
    !isCompleted && isInRoom
      ? '<div class="panel" style="margin-bottom:20px;">' +
          '<div class="panel-header">' +
            '<h2 class="panel-title">Recording &amp; Speech-to-Text Capture</h2>' +
            `<span class="panel-meta">${transcripts.length} saved transcript segment${transcripts.length === 1 ? '' : 's'}</span>` +
          '</div>' +
          '<div class="panel-body">' +
            recordingBannerHtml +
            '<div class="meet-record-footer">' +
              '<div style="font-size:0.8125rem; color:var(--text-secondary);">' +
                (isLocalRecording
                  ? 'Microphone capture active. Click <strong>Stop Recording</strong> to transcribe and store this conversation segment.'
                  : isLocalTranscribing
                    ? 'Please wait while Gemini Speech-to-Text transcribes your recording...'
                    : 'Capture conversation only after participants are informed and recording is started.') +
              '</div>' +
              '<div class="recorder-controls">' +
                (!isLocalRecording && !isLocalTranscribing
                  ? '<button type="button" class="btn btn-primary" id="room-start-rec-btn">Start Recording</button>'
                  : '') +
                (isLocalRecording
                  ? '<button type="button" class="btn btn-danger" id="room-stop-rec-btn">Stop Recording &amp; Transcribe</button>'
                  : '') +
              '</div>' +
            '</div>' +
            (isLocalRecording
              ? '<div class="meet-live-preview-box">' +
                  '<span class="meet-live-preview-label">Live caption preview (finalized via Speech-to-Text on stop):</span> ' +
                  `<span id="meet-live-caption-preview">${UI.escapeHtml(audioRec.livePreviewText || 'Listening...')}</span>` +
                '</div>'
              : '') +
          '</div>' +
        '</div>'
      : recordingBannerHtml
        ? `<div style="margin-bottom:20px;">${recordingBannerHtml}</div>`
        : '';

  const messagesHtml =
    messages.length === 0
      ? '<p style="color:var(--text-muted); font-size:0.875rem;">No room messages yet. Participants can communicate here during the meeting.</p>'
      : '<div class="meet-chat-feed" id="meet-chat-feed">' +
          messages
            .map((msg) => {
              if (msg.kind === 'system') {
                return (
                  '<div class="meet-chat-system">' +
                    `<span>${UI.escapeHtml(msg.text)}</span>` +
                    `<span class="mono">${UI.escapeHtml(msg.createdAt ? UI.formatDateTime(msg.createdAt) : '')}</span>` +
                  '</div>'
                );
              }
              const isSelf = activeSession && msg.senderId === activeSession.uid;
              return (
                `<div class="meet-chat-item${isSelf ? ' is-self' : ''}">` +
                  '<div class="comment-header">' +
                    `<span><span class="comment-author">${UI.escapeHtml(msg.senderName)}</span><span class="comment-role">${msg.senderRole === 'admin' ? 'Admin' : 'Employee'}</span></span>` +
                    `<span class="comment-time">${UI.escapeHtml(msg.createdAt ? UI.formatDateTime(msg.createdAt) : '')}</span>` +
                  '</div>' +
                  `<div class="comment-text">${UI.escapeHtml(msg.text)}</div>` +
                '</div>'
              );
            })
            .join('') +
        '</div>';

  const transcriptsHtml =
    transcripts.length === 0
      ? '<p style="color:var(--text-muted); font-size:0.875rem;">No spoken transcript segments have been recorded yet.</p>'
      : '<div class="meet-transcript-list">' +
          transcripts
            .map(
              (seg) =>
                '<div class="meet-transcript-item">' +
                  '<div class="comment-header">' +
                    `<span><span class="comment-author">${UI.escapeHtml(seg.speakerName)}</span><span class="comment-role">${Number(seg.durationSec || 0)}s</span></span>` +
                    `<span class="comment-time">${UI.escapeHtml(UI.formatDateTime(seg.recordedAt || seg.createdAt))}</span>` +
                  '</div>' +
                  `<div class="comment-text">${UI.escapeHtml(seg.text)}</div>` +
                '</div>'
            )
            .join('') +
        '</div>';

  const participantsHtml = rosterList
    .map((p) => {
      const stateBadge = p.inRoom
        ? '<span class="badge status-completed"><span class="status-dot"></span>In Room</span>'
        : p.hasJoined
          ? '<span class="badge status-to-do">Left</span>'
          : '<span class="badge status-pending">Invited</span>';
      return (
        '<div class="meet-roster-row">' +
          '<div>' +
            `<div class="meet-participant-name">${UI.escapeHtml(p.name)}</div>` +
            `<div class="meet-participant-sub">${UI.escapeHtml(UI.formatRoleLabel(p.role))}${p.designation ? ' &middot; ' + UI.escapeHtml(p.designation) : ''}</div>` +
          '</div>' +
          stateBadge +
        '</div>'
      );
    })
    .join('');

  const prevChatInput = container.querySelector('#meet-chat-input');
  const prevChatFocused = Boolean(prevChatInput && document.activeElement === prevChatInput);
  const prevChatVal = prevChatInput ? prevChatInput.value : '';
  const prevChatCaret = prevChatFocused ? prevChatInput.selectionStart : null;

  container.innerHTML =
    '<div style="margin-bottom:14px;">' +
      '<button type="button" class="btn btn-ghost btn-sm" id="room-back-btn">&larr; Back to Meetings</button>' +
    '</div>' +

    '<div class="panel" style="margin-bottom:20px;">' +
      '<div class="panel-body">' +
        '<div class="meet-simple-row">' +
          '<div class="meet-simple-info">' +
            '<div class="meet-card-title-row" style="margin-bottom:8px;">' +
              `<span class="mono meet-code-tag">${UI.escapeHtml(meeting.meetingCode)}</span>` +
              renderStatusBadge(meeting.status) +
              `<span class="badge priority-badge priority-low">${UI.escapeHtml(meeting.meetingType)}</span>` +
            '</div>' +
            `<h1 class="page-title" style="margin-bottom:6px;">${UI.escapeHtml(meeting.title)}</h1>` +
            '<div class="meet-card-meta">' +
              `<span><strong>Date:</strong> ${UI.escapeHtml(UI.formatDate(meeting.meetingDate))} at ${UI.escapeHtml(meeting.startTime)}</span>` +
              '<span aria-hidden="true">&middot;</span>' +
              `<span><strong>Participants:</strong> ${UI.escapeHtml((meeting.participantNames || []).join(', '))}</span>` +
            '</div>' +
            (meeting.meetUrl
              ? `<div style="margin-top:8px;"><a class="meet-card-url" href="${UI.escapeHtml(meeting.meetUrl)}" target="_blank" rel="noopener noreferrer">${UI.escapeHtml(meeting.meetUrl)}</a></div>`
              : '') +
          '</div>' +
          `<div class="meet-simple-actions">${topActionsHtml}</div>` +
        '</div>' +
      '</div>' +
    '</div>' +

    (isCompleted ? renderMomSectionHtml(meeting, mom) : '') +

    recordingControlsPanelHtml +

    '<div class="details-grid">' +
      '<div>' +
        '<div class="panel" style="margin-bottom:20px;">' +
          '<div class="panel-header"><h2 class="panel-title">Meeting Agenda</h2></div>' +
          `<div class="panel-body"><p class="task-description-prose">${UI.escapeHtml(meeting.agenda || 'No agenda provided.')}</p></div>` +
        '</div>' +

        '<div class="panel" style="margin-bottom:20px;">' +
          '<div class="panel-header">' +
            '<h2 class="panel-title">Room Communication</h2>' +
            `<span class="panel-meta">${messages.length} message${messages.length === 1 ? '' : 's'}</span>` +
          '</div>' +
          '<div class="panel-body">' +
            messagesHtml +
            (!isCompleted && isInvited
              ? '<form id="meet-chat-form" class="meet-chat-form">' +
                  '<input type="text" id="meet-chat-input" class="form-control" placeholder="Send a message to participants in this meeting..." autocomplete="off">' +
                  '<button type="submit" class="btn btn-primary">Send</button>' +
                '</form>'
              : '') +
          '</div>' +
        '</div>' +

        '<div class="panel">' +
          '<div class="panel-header">' +
            '<h2 class="panel-title">Saved Meeting Transcript</h2>' +
            `<span class="panel-meta">${transcripts.length} segment${transcripts.length === 1 ? '' : 's'}</span>` +
          '</div>' +
          `<div class="panel-body">${transcriptsHtml}</div>` +
        '</div>' +
      '</div>' +

      '<div>' +
        '<div class="panel">' +
          '<div class="panel-header">' +
            '<h2 class="panel-title">Participants</h2>' +
            `<span class="panel-meta">${meeting.activeParticipantIds.length} in room</span>` +
          '</div>' +
          `<div class="panel-body">${participantsHtml}</div>` +
        '</div>' +
      '</div>' +
    '</div>';

  const restoredChatInput = container.querySelector('#meet-chat-input');
  if (restoredChatInput && prevChatVal) {
    restoredChatInput.value = prevChatVal;
  }
  if (restoredChatInput && prevChatFocused) {
    restoredChatInput.focus();
    if (prevChatCaret !== null) {
      restoredChatInput.setSelectionRange(prevChatCaret, prevChatCaret);
    }
  }

  container.querySelector('#room-back-btn').addEventListener('click', closeMeetingRoomView);

  const chatFeed = container.querySelector('#meet-chat-feed');
  if (chatFeed) {
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  const joinBtn = container.querySelector('#room-join-btn');
  if (joinBtn) {
    joinBtn.addEventListener('click', async function () {
      joinBtn.disabled = true;
      try {
        await API.joinMeetingRoom(meeting.id, activeSession);
        UI.showToast('You joined the meeting room.', 'success');
      } catch (err) {
        UI.showToast(err.message || 'Could not join meeting room.', 'error');
        joinBtn.disabled = false;
      }
    });
  }

  const leaveBtn = container.querySelector('#room-leave-btn');
  if (leaveBtn) {
    leaveBtn.addEventListener('click', async function () {
      leaveBtn.disabled = true;
      try {
        if (audioRec.status === 'recording' && audioRec.meetingId === meeting.id) {
          UI.showToast('Finalizing your recording transcript before leaving...', 'info');
          await stopAndTranscribeCurrentRecording();
        }
        const res = await API.leaveMeetingRoom(meeting.id, activeSession);
        if (res && res.autoCompleted) {
          UI.showToast('All participants left. Generating Minutes of Meeting (MoM)...', 'info');
          autoMomAttemptedIds.add(meeting.id);
          await API.generateAndSaveMeetingMom(meeting.id, activeSession);
        } else {
          UI.showToast('You left the meeting room.', 'info');
        }
      } catch (err) {
        UI.showToast(err.message || 'Could not leave meeting.', 'error');
        leaveBtn.disabled = false;
      }
    });
  }

  const endBtn = container.querySelector('#room-end-btn');
  if (endBtn) {
    endBtn.addEventListener('click', function () {
      UI.confirmDialog({
        title: 'End Meeting',
        message: 'End this meeting for all participants and automatically generate the Minutes of Meeting (MoM) from any recorded transcript?',
        confirmLabel: 'End Meeting',
        confirmVariant: 'danger',
        onConfirm: async function () {
          try {
            if (audioRec.status === 'recording' && audioRec.meetingId === meeting.id) {
              UI.showToast('Finalizing recording transcript before ending meeting...', 'info');
              await stopAndTranscribeCurrentRecording();
            }
            await API.endMeetingRoom(meeting.id, activeSession);
            autoMomAttemptedIds.add(meeting.id);
            const momRes = await API.generateAndSaveMeetingMom(meeting.id, activeSession);
            if (momRes && momRes.ok) {
              UI.showToast('Meeting completed and MoM generated.', 'success');
            } else if (momRes && momRes.reason === 'unavailable') {
              UI.showToast(momRes.message, 'info');
            }
          } catch (err) {
            UI.showToast(err.message || 'Could not end meeting.', 'error');
          }
        }
      });
    });
  }

  const startRecBtn = container.querySelector('#room-start-rec-btn');
  if (startRecBtn) {
    startRecBtn.addEventListener('click', function () {
      openRecordingConsentModal(meeting);
    });
  }

  const stopRecBtn = container.querySelector('#room-stop-rec-btn');
  if (stopRecBtn) {
    stopRecBtn.addEventListener('click', function () {
      stopAndTranscribeCurrentRecording();
    });
  }

  const chatForm = container.querySelector('#meet-chat-form');
  if (chatForm) {
    chatForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      const input = container.querySelector('#meet-chat-input');
      const txt = input ? input.value.trim() : '';
      if (!txt) return;
      input.value = '';
      try {
        await API.sendMeetingMessage(meeting.id, txt, activeSession);
      } catch (err) {
        input.value = txt;
        UI.showToast(err.message || 'Could not send message.', 'error');
      }
    });
  }

  const viewMomBtn = container.querySelector('#room-view-mom-btn');
  if (viewMomBtn) {
    viewMomBtn.addEventListener('click', function () {
      const panel = container.querySelector('#mom-section-panel');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const pdfBtns = [
    container.querySelector('#room-download-pdf-btn'),
    container.querySelector('#room-top-pdf-btn')
  ].filter(Boolean);
  pdfBtns.forEach((btn) => {
    btn.addEventListener('click', function () {
      exportMomToPdf(meeting, mom);
    });
  });

  const regenBtns = [
    container.querySelector('#room-regen-mom-btn'),
    container.querySelector('#room-top-regen-btn')
  ].filter(Boolean);
  regenBtns.forEach((btn) => {
    btn.addEventListener('click', async function () {
      btn.disabled = true;
      try {
        const res = await API.generateAndSaveMeetingMom(meeting.id, activeSession);
        if (res.ok) {
          UI.showToast('Minutes of Meeting regenerated from saved transcript.', 'success');
        } else {
          UI.showToast(res.message || 'No meeting transcript is available.', 'info');
        }
      } catch (err) {
        UI.showToast(err.message || 'Could not regenerate MoM.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderCurrentMeetScreen() {
  if (!activeMeetContainer || !activeSession) return;
  if (selectedMeetingId) {
    renderMeetingRoomScreen(activeMeetContainer);
  } else {
    renderMeetingsOverview(activeMeetContainer);
  }
}

/* ---------------- Public View Renderer ---------------- */
export function renderMeetView(container, session) {
  activeMeetContainer = container;
  activeSession = session;

  if (directoryUnsub) directoryUnsub();
  if (meetingsUnsub) meetingsUnsub();

  directoryUnsub = API.subscribeDirectory(
    function (members) {
      cachedDirectory = members;
    },
    function (err) {
      console.warn('[TaskFlow] Directory listener warning:', err);
    }
  );

  meetingsUnsub = API.subscribeMeetings(
    session,
    function (meetings) {
      cachedMeetings = meetings;
      if (!selectedMeetingId) {
        renderCurrentMeetScreen();
      }
    },
    function (err) {
      console.warn('[TaskFlow] Meetings listener error:', err);
    }
  );

  renderCurrentMeetScreen();

  return function cleanupMeetView() {
    if (audioRec.status === 'recording') {
      stopAndTranscribeCurrentRecording();
    }
    if (directoryUnsub) {
      directoryUnsub();
      directoryUnsub = null;
    }
    if (meetingsUnsub) {
      meetingsUnsub();
      meetingsUnsub = null;
    }
    if (roomUnsub) {
      roomUnsub();
      roomUnsub = null;
    }
    activeMeetContainer = null;
  };
}

export const Meet = {
  renderMeetView
};

window.CTM = window.CTM || {};
window.CTM.Meet = Meet;
