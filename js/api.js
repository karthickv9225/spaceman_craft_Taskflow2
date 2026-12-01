/**
 * Firebase Authentication & Cloud Firestore Data Layer for TaskFlow.
 * Enforces blueprint constraints, structured Firestore error handling,
 * and real-time onSnapshot listeners across Admin & Employee dashboards.
 */
import {
  EmailAuthProvider,
  OperationType,
  addDoc,
  auth,
  collection,
  createEmployeeAuthUser,
  createUserWithEmailAndPassword,
  db,
  deleteDoc,
  doc,
  firebaseConfig,
  getDoc,
  getDocFromServer,
  getDocs,
  getIdToken,
  handleFirestoreError,
  onSnapshot,
  orderBy,
  query,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  serverTimestamp,
  setDoc,
  signInWithEmailAndPassword,
  signOut,
  updateDoc,
  updatePassword,
  updateProfile,
  where,
  writeBatch
} from './firebase.js';

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}$/;
export const DEFAULT_MEET_URL = 'https://meet.google.com/bxa-ybff-oqx';

function toIso(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function clampString(val, maxLen) {
  return String(val || '').trim().slice(0, maxLen);
}

function isAdminRole(role) {
  const clean = String(role || '').trim().toLowerCase();
  return clean === 'admin' || clean === 'administrator';
}

function normalizeRoleValue(rawRole, fallback = 'employee') {
  const clean = clampString(rawRole, 80);
  if (!clean) return fallback;
  const lower = clean.toLowerCase();
  if (lower === 'admin' || lower === 'administrator') return 'admin';
  if (lower === 'employee') return 'employee';
  return clean;
}

function mapUserDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    uid: data.uid || snap.id,
    employeeId: data.employeeId || '',
    name: data.name || '',
    email: data.email || '',
    role: data.role || 'employee',
    department: data.department || '',
    designation: data.designation || '',
    joiningDate: data.joiningDate || '',
    status: data.status || 'Active',
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt)
  };
}

function mapTaskDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    taskCode: data.taskCode || snap.id,
    title: data.title || '',
    description: data.description || '',
    assignedTo: data.assignedTo || '',
    assignedToName: data.assignedToName || 'Unassigned',
    assignedEmployeeCode: data.assignedEmployeeCode || '',
    createdBy: data.createdBy || '',
    priority: data.priority || 'Medium',
    status: data.status || 'To Do',
    startDate: data.startDate || '',
    dueDate: data.dueDate || '',
    progress: Number(data.progress || 0),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt)
  };
}

function mapCommentDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    taskId: data.taskId || '',
    authorId: data.authorId || '',
    authorName: data.authorName || '',
    authorRole: data.authorRole || 'employee',
    message: data.message || '',
    createdAt: toIso(data.createdAt)
  };
}

function mapActivityDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    taskId: data.taskId || '',
    assignedTo: data.assignedTo || '',
    taskOwnerId: data.taskOwnerId || '',
    actorId: data.actorId || '',
    actorName: data.actorName || '',
    action: data.action || '',
    createdAt: toIso(data.createdAt)
  };
}

function mapDirectoryMemberDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    uid: data.uid || snap.id,
    name: data.name || '',
    role: data.role || 'employee',
    designation: data.designation || '',
    status: data.status || 'Active',
    updatedAt: toIso(data.updatedAt)
  };
}

function mapMeetingDoc(snap) {
  const data = snap.data() || {};
  const participantIds = Array.isArray(data.participantIds) ? data.participantIds : [];
  const participantNames = Array.isArray(data.participantNames) ? data.participantNames : [];
  const activeParticipantIds = Array.isArray(data.activeParticipantIds) ? data.activeParticipantIds : [];
  let status = data.status || 'Upcoming';
  if (status === 'Active') status = 'Ongoing';
  if (status === 'Ended') status = 'Completed';
  return {
    id: snap.id,
    meetingCode: data.meetingCode || snap.id.slice(0, 8).toUpperCase(),
    title: data.title || '',
    agenda: data.agenda || data.notes || '',
    meetingDate: data.meetingDate || (data.createdAt ? toIso(data.createdAt).slice(0, 10) : ''),
    startTime: data.startTime || '09:00',
    meetingType: data.meetingType === 'In-person' ? 'In-person' : 'Online',
    meetUrl: data.meetUrl || '',
    status,
    createdBy: data.createdBy || '',
    createdByName: data.createdByName || '',
    participantIds,
    participantNames,
    activeParticipantIds,
    startedAt: toIso(data.startedAt),
    endedAt: toIso(data.endedAt),
    isRecording: Boolean(data.isRecording),
    recordingStartedBy: data.recordingStartedBy || '',
    recordingStartedByName: data.recordingStartedByName || '',
    recordingConsentMessage: data.recordingConsentMessage || '',
    momStatus: data.momStatus || 'none',
    momError: data.momError || '',
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt)
  };
}

function mapMeetingParticipantDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    uid: data.uid || snap.id,
    name: data.name || '',
    role: data.role || 'employee',
    designation: data.designation || '',
    inRoom: Boolean(data.inRoom),
    hasJoined: Boolean(data.hasJoined),
    joinedAt: toIso(data.joinedAt),
    leftAt: toIso(data.leftAt),
    updatedAt: toIso(data.updatedAt)
  };
}

function mapMeetingMessageDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    meetingId: data.meetingId || '',
    senderId: data.senderId || '',
    senderName: data.senderName || '',
    senderRole: data.senderRole || 'employee',
    kind: data.kind === 'system' ? 'system' : 'chat',
    text: data.text || '',
    createdAt: toIso(data.createdAt)
  };
}

function mapMeetingTranscriptDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    meetingId: data.meetingId || '',
    speakerId: data.speakerId || '',
    speakerName: data.speakerName || '',
    text: data.text || '',
    recordedAt: toIso(data.recordedAt),
    durationSec: Number(data.durationSec || 0),
    source: data.source || 'gemini-3.5-transcribe',
    createdAt: toIso(data.createdAt)
  };
}

function mapMeetingMomDoc(snap) {
  const data = snap.data() || {};
  return {
    id: snap.id,
    meetingId: data.meetingId || '',
    meetingTitle: data.meetingTitle || '',
    meetingDateTime: data.meetingDateTime || '',
    participants: Array.isArray(data.participants) ? data.participants : [],
    agenda: data.agenda || 'Not discussed',
    keyDiscussionPoints: Array.isArray(data.keyDiscussionPoints) ? data.keyDiscussionPoints : ['Not discussed'],
    importantDecisions: Array.isArray(data.importantDecisions) ? data.importantDecisions : ['Not discussed'],
    suggestions: Array.isArray(data.suggestions) ? data.suggestions : ['Not discussed'],
    actionItems: Array.isArray(data.actionItems) ? data.actionItems : [],
    deadlines: Array.isArray(data.deadlines) ? data.deadlines : ['Not discussed'],
    nextMeetingDate: data.nextMeetingDate || 'Not discussed',
    meetingSummary: data.meetingSummary || '',
    transcriptWordCount: Number(data.transcriptWordCount || 0),
    generatedByUid: data.generatedByUid || '',
    generatedByName: data.generatedByName || '',
    generatedAt: toIso(data.generatedAt)
  };
}

function sortDescByCreatedAt(items) {
  return [...items].sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tB - tA;
  });
}

function sortAscByCreatedAt(items) {
  return [...items].sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tA - tB;
  });
}

function formatFirebaseAuthError(err) {
  const code = err && err.code ? err.code : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/email-already-in-use':
      return 'An account with this email address already exists.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many failed sign-in attempts. Please wait a moment and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled in Firebase Authentication.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is disabled in Firebase Console. Enable Email/Password under Authentication -> Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network error communicating with Firebase. Check your connection and try again.';
    case 'auth/requires-recent-login':
      return 'Please re-enter your current password to complete this security-sensitive update.';
    default:
      return (err && err.message) || 'Authentication request failed.';
  }
}

export async function getAuthStatus() {
  const configured = Boolean(firebaseConfig && firebaseConfig.projectId && firebaseConfig.apiKey);
  if (!configured) {
    return {
      firebaseConnected: false,
      firebaseConfigured: false,
      adminInitialized: false,
      error: 'Firebase configuration is missing.'
    };
  }
  try {
    const snap = await getDoc(doc(db, 'meta', 'workspace'));
    return {
      firebaseConnected: true,
      firebaseConfigured: true,
      adminInitialized: snap.exists()
    };
  } catch (err) {
    return {
      firebaseConnected: false,
      firebaseConfigured: true,
      adminInitialized: false,
      error: err && err.message ? err.message : 'Unable to reach Cloud Firestore.'
    };
  }
}

export async function setupAdmin(payload) {
  const name = clampString(payload && payload.name, 100);
  const email = clampString(payload && payload.email, 254).toLowerCase();
  const password = String((payload && payload.password) || '');

  if (!name || !email || password.length < 6) {
    throw new Error('Administrator name, valid email, and password (min 6 characters) are required.');
  }

  let credential;
  try {
    credential = await createUserWithEmailAndPassword(auth, email, password);
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }

  const user = credential.user;
  try {
    await updateProfile(user, { displayName: name });
  } catch (_err) {
    // Non-fatal display name sync
  }

  const today = new Date().toISOString().slice(0, 10);
  const batch = writeBatch(db);
  batch.set(doc(db, 'meta', 'workspace'), {
    adminInitialized: true,
    createdAt: serverTimestamp()
  });
  batch.set(doc(db, 'users', user.uid), {
    uid: user.uid,
    employeeId: 'ADM-001',
    name,
    email,
    role: 'admin',
    department: 'Management',
    designation: 'Administrator',
    joiningDate: today,
    status: 'Active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  batch.set(doc(db, 'directory', user.uid), {
    uid: user.uid,
    name,
    role: 'admin',
    designation: 'Administrator',
    status: 'Active',
    updatedAt: serverTimestamp()
  });

  try {
    await batch.commit();
  } catch (err) {
    // Roll back auth creation if workspace was already initialized by someone else
    try {
      await signOut(auth);
    } catch (_e) {
      // ignore
    }
    handleFirestoreError(err, OperationType.WRITE, 'meta/workspace');
  }

  const userSnap = await getDoc(doc(db, 'users', user.uid));
  return { user: mapUserDoc(userSnap) };
}

export async function login(email, password) {
  const cleanEmail = clampString(email, 254).toLowerCase();
  const cleanPassword = String(password || '');

  let credential;
  try {
    credential = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }

  const uid = credential.user.uid;
  let userSnap;
  try {
    userSnap = await getDoc(doc(db, 'users', uid));
  } catch (err) {
    await signOut(auth);
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  if (!userSnap.exists()) {
    await signOut(auth);
    throw new Error('Your account profile was not found. Ask an administrator to add your account.');
  }

  const user = mapUserDoc(userSnap);
  if (user.status === 'Inactive') {
    await signOut(auth);
    throw new Error('Your account has been deactivated. Contact an administrator.');
  }

  return { user };
}

export async function logout() {
  await signOut(auth);
}

async function fetchUserDocFresh(uid) {
  const userRef = doc(db, 'users', uid);
  try {
    return await getDocFromServer(userRef);
  } catch (err) {
    const code = err && err.code ? err.code : '';
    const msg = err && err.message ? err.message : '';
    if (code === 'unavailable' || msg.includes('offline')) {
      return await getDoc(userRef);
    }
    throw err;
  }
}

export async function getMe() {
  await auth.authStateReady();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { user: null };
  }

  try {
    const userSnap = await fetchUserDocFresh(currentUser.uid);
    if (!userSnap.exists()) {
      await signOut(auth);
      return { user: null };
    }
    const user = mapUserDoc(userSnap);
    if (user.status === 'Inactive') {
      await signOut(auth);
      return { user: null };
    }
    return { user };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${currentUser.uid}`);
  }
}

export async function refreshUserProfile(targetUid) {
  await auth.authStateReady();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return { user: null };
  }
  const uid = clampString(targetUid, 128) || currentUser.uid;
  if (!ID_PATTERN.test(uid)) {
    throw new Error('Invalid user ID.');
  }
  try {
    const userSnap = await fetchUserDocFresh(uid);
    if (!userSnap.exists()) {
      return { user: null };
    }
    return { user: mapUserDoc(userSnap) };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
}

export function subscribeCurrentUser(uid, onUpdate, onError) {
  const cleanUid = clampString(uid, 128);
  if (!cleanUid || !ID_PATTERN.test(cleanUid)) {
    return () => {};
  }
  return onSnapshot(
    doc(db, 'users', cleanUid),
    (snap) => {
      if (snap.exists() && typeof onUpdate === 'function') {
        onUpdate(mapUserDoc(snap));
      }
    },
    (err) => {
      if (typeof onError === 'function') {
        onError(err);
      } else {
        try {
          handleFirestoreError(err, OperationType.GET, `users/${cleanUid}`);
        } catch (_logged) {
          // Listener error logged via handleFirestoreError
        }
      }
    }
  );
}

export async function updateCurrentProfile(payload) {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('You must be signed in to update your profile.');
  }

  const name = clampString(payload && payload.name, 100);
  if (!name) {
    throw new Error('Full name is required.');
  }

  const newPassword = payload && payload.newPassword ? String(payload.newPassword) : '';
  const currentPassword = payload && payload.currentPassword ? String(payload.currentPassword) : '';

  if (newPassword && newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }

  if (newPassword) {
    try {
      if (currentPassword && currentUser.email) {
        const cred = EmailAuthProvider.credential(currentUser.email, currentPassword);
        await reauthenticateWithCredential(currentUser, cred);
      }
      await updatePassword(currentUser, newPassword);
    } catch (err) {
      const code = err && err.code ? err.code : '';
      const message =
        currentPassword && (code === 'auth/invalid-credential' || code === 'auth/wrong-password')
          ? 'Current password is incorrect.'
          : formatFirebaseAuthError(err);
      const error = new Error(message);
      error.code = code;
      throw error;
    }
  }

  try {
    const userSnap = await getDoc(doc(db, 'users', currentUser.uid));
    if (userSnap.exists()) {
      const currentData = mapUserDoc(userSnap);
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', currentUser.uid), {
        name,
        updatedAt: serverTimestamp()
      });
      batch.set(doc(db, 'directory', currentUser.uid), {
        uid: currentUser.uid,
        name,
        role: clampString(currentData.role, 80) || 'employee',
        designation: clampString(currentData.designation, 80) || (isAdminRole(currentData.role) ? 'Administrator' : 'Employee'),
        status: currentData.status === 'Inactive' ? 'Inactive' : 'Active',
        updatedAt: serverTimestamp()
      });
      await batch.commit();
    } else {
      await updateDoc(doc(db, 'users', currentUser.uid), {
        name,
        updatedAt: serverTimestamp()
      });
    }
    await updateProfile(currentUser, { displayName: name });
    const updatedSnap = await getDoc(doc(db, 'users', currentUser.uid));
    return { user: mapUserDoc(updatedSnap) };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${currentUser.uid}`);
  }
}

export function computeEmployeeStats(employees, tasks) {
  const today = new Date().toISOString().slice(0, 10);
  return employees.map((emp) => {
    const empTasks = tasks.filter((t) => t.assignedTo === emp.id);
    const totalTasks = empTasks.length;
    const completedTasks = empTasks.filter((t) => t.status === 'Completed').length;
    const overdueTasks = empTasks.filter(
      (t) => t.status !== 'Completed' && t.dueDate && String(t.dueDate).slice(0, 10) < today
    ).length;
    const avgCompletion =
      totalTasks > 0
        ? Math.round(empTasks.reduce((sum, t) => sum + Number(t.progress || 0), 0) / totalTasks)
        : 0;
    return {
      ...emp,
      stats: { totalTasks, completedTasks, overdueTasks, avgCompletion }
    };
  });
}

export function computeDashboardCounts(employees, tasks) {
  const totalEmployees = (employees || []).length;
  const totalTasks = (tasks || []).length;
  const pendingTasks = (tasks || []).filter((t) => t.status === 'To Do' || t.status === 'Pending').length;
  const inProgressTasks = (tasks || []).filter((t) => t.status === 'In Progress' || t.status === 'Review').length;
  const blockedTasks = (tasks || []).filter((t) => t.status === 'Blocked').length;
  const completedTasks = (tasks || []).filter((t) => t.status === 'Completed').length;

  return {
    totalEmployees,
    totalTasks,
    myTotalTasks: totalTasks,
    pendingTasks,
    inProgressTasks,
    blockedTasks,
    completedTasks
  };
}

export function subscribeUsers(onData, onError) {
  return onSnapshot(
    collection(db, 'users'),
    (snapshot) => {
      onData(sortDescByCreatedAt(snapshot.docs.map(mapUserDoc)));
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'users');
    }
  );
}

export function subscribeEmployees(onData, onError) {
  return onSnapshot(
    collection(db, 'users'),
    (snapshot) => {
      const all = snapshot.docs.map(mapUserDoc).filter((u) => !isAdminRole(u.role));
      onData(sortDescByCreatedAt(all));
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'users');
    }
  );
}

export function subscribeTasks(session, onData, onError) {
  const ref =
    isAdminRole(session.role)
      ? collection(db, 'tasks')
      : query(collection(db, 'tasks'), where('assignedTo', '==', session.uid));

  return onSnapshot(
    ref,
    (snapshot) => {
      onData(sortDescByCreatedAt(snapshot.docs.map(mapTaskDoc)));
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'tasks');
    }
  );
}

export async function syncDirectoryMember(userProfile) {
  if (!userProfile || !userProfile.uid) return;
  try {
    await setDoc(doc(db, 'directory', userProfile.uid), {
      uid: userProfile.uid,
      name: clampString(userProfile.name, 100) || 'Team Member',
      role: clampString(userProfile.role, 80) || 'employee',
      designation:
        clampString(userProfile.designation, 80) ||
        (isAdminRole(userProfile.role) ? 'Administrator' : 'Employee'),
      status: userProfile.status === 'Inactive' ? 'Inactive' : 'Active',
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    console.warn('[TaskFlow] Could not sync directory profile:', err);
  }
}

export async function syncAllUsersToDirectory() {
  try {
    const snap = await getDocs(collection(db, 'users'));
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      const chunk = docs.slice(i, i + 400);
      chunk.forEach((d) => {
        const u = mapUserDoc(d);
        batch.set(doc(db, 'directory', u.uid), {
          uid: u.uid,
          name: clampString(u.name, 100) || 'Team Member',
          role: clampString(u.role, 80) || 'employee',
          designation:
            clampString(u.designation, 80) || (isAdminRole(u.role) ? 'Administrator' : 'Employee'),
          status: u.status === 'Inactive' ? 'Inactive' : 'Active',
          updatedAt: serverTimestamp()
        });
      });
      await batch.commit();
    }
  } catch (err) {
    console.warn('[TaskFlow] Could not sync all users to directory:', err);
  }
}

export function subscribeDirectory(onData, onError) {
  const ref = query(collection(db, 'directory'), where('status', '==', 'Active'));
  return onSnapshot(
    ref,
    (snapshot) => {
      const list = snapshot.docs.map(mapDirectoryMemberDoc).sort((a, b) => {
        const aAdmin = isAdminRole(a.role);
        const bAdmin = isAdminRole(b.role);
        if (aAdmin !== bAdmin) return aAdmin ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'directory');
    }
  );
}

export function subscribeMeetings(session, onData, onError) {
  const ref =
    session && isAdminRole(session.role)
      ? collection(db, 'meetings')
      : query(collection(db, 'meetings'), where('participantIds', 'array-contains', session.uid));

  return onSnapshot(
    ref,
    (snapshot) => {
      const items = snapshot.docs.map(mapMeetingDoc).sort((a, b) => {
        const aKey = `${a.meetingDate || ''}T${a.startTime || '00:00'}`;
        const bKey = `${b.meetingDate || ''}T${b.startTime || '00:00'}`;
        if (aKey !== bKey) return bKey.localeCompare(aKey);
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });
      onData(items);
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, 'meetings');
    }
  );
}

export function subscribeMeetingRoom(meetingId, onData, onError) {
  let meetingState = undefined;
  let participantsState = [];
  let messagesState = [];
  let transcriptsState = [];
  let momState = null;
  let meetingLoaded = false;

  const emit = () => {
    if (!meetingLoaded) return;
    onData({
      meeting: meetingState,
      participants: [...participantsState].sort((a, b) => {
        if (a.inRoom !== b.inRoom) return a.inRoom ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
      messages: sortAscByCreatedAt(messagesState),
      transcripts: [...transcriptsState].sort((a, b) => {
        const tA = a.recordedAt ? new Date(a.recordedAt).getTime() : 0;
        const tB = b.recordedAt ? new Date(b.recordedAt).getTime() : 0;
        return tA - tB;
      }),
      mom: momState
    });
  };

  const unsubMeeting = onSnapshot(
    doc(db, 'meetings', meetingId),
    (snap) => {
      meetingLoaded = true;
      meetingState = snap.exists() ? mapMeetingDoc(snap) : null;
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubParticipants = onSnapshot(
    collection(db, 'meetings', meetingId, 'participants'),
    (snap) => {
      participantsState = snap.docs.map(mapMeetingParticipantDoc);
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubMessages = onSnapshot(
    query(collection(db, 'meetings', meetingId, 'messages'), orderBy('createdAt', 'asc')),
    (snap) => {
      messagesState = snap.docs.map(mapMeetingMessageDoc);
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubTranscripts = onSnapshot(
    query(collection(db, 'meetings', meetingId, 'transcripts'), orderBy('createdAt', 'asc')),
    (snap) => {
      transcriptsState = snap.docs.map(mapMeetingTranscriptDoc);
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubMom = onSnapshot(
    doc(db, 'meetings', meetingId, 'mom', 'latest'),
    (snap) => {
      momState = snap.exists() ? mapMeetingMomDoc(snap) : null;
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  return () => {
    unsubMeeting();
    unsubParticipants();
    unsubMessages();
    unsubTranscripts();
    unsubMom();
  };
}

export function subscribeTaskDetails(taskId, onData, onError) {
  let taskState = undefined;
  let commentsState = [];
  let activitiesState = [];
  let taskLoaded = false;

  const emit = () => {
    if (!taskLoaded) return;
    onData({
      task: taskState,
      comments: sortAscByCreatedAt(commentsState),
      activities: sortDescByCreatedAt(activitiesState)
    });
  };

  const unsubTask = onSnapshot(
    doc(db, 'tasks', taskId),
    (snap) => {
      taskLoaded = true;
      taskState = snap.exists() ? mapTaskDoc(snap) : null;
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubComments = onSnapshot(
    collection(db, 'tasks', taskId, 'comments'),
    (snap) => {
      commentsState = snap.docs.map(mapCommentDoc);
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubActivities = onSnapshot(
    query(collection(db, 'taskActivities'), where('taskId', '==', taskId)),
    (snap) => {
      activitiesState = snap.docs.map(mapActivityDoc);
      emit();
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  return () => {
    unsubTask();
    unsubComments();
    unsubActivities();
  };
}

export async function listEmployees() {
  try {
    const snap = await getDocs(collection(db, 'users'));
    const list = snap.docs.map(mapUserDoc).filter((u) => !isAdminRole(u.role));
    return { employees: sortDescByCreatedAt(list) };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function getNextEmployeeId() {
  const snap = await getDocs(collection(db, 'users'));
  const allUsers = snap.docs.map(mapUserDoc);
  let maxNum = 0;
  for (const emp of allUsers) {
    const m = /^EMP-(\d+)$/i.exec(emp.employeeId || '');
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  const next = String(maxNum + 1).padStart(3, '0');
  return { nextEmployeeId: `EMP-${next}` };
}

export async function createEmployee(payload) {
  let employeeId = clampString(payload.employeeId, 32).toUpperCase();
  if (!employeeId) {
    const nextRes = await getNextEmployeeId();
    employeeId = nextRes.nextEmployeeId || 'EMP-001';
  }
  const name = clampString(payload.name, 100);
  const email = clampString(payload.email, 254).toLowerCase();
  const password = String(payload.password || '');
  const role = normalizeRoleValue(payload.role, 'employee');
  const department = clampString(payload.department, 80) || 'General';
  const designation = clampString(payload.designation, 80);
  const joiningDate = clampString(payload.joiningDate, 10) || new Date().toISOString().slice(0, 10);
  const status = payload.status === 'Inactive' ? 'Inactive' : 'Active';

  if (!ID_PATTERN.test(employeeId)) {
    throw new Error('Employee ID may only contain letters, numbers, hyphens, and underscores.');
  }
  if (!DATE_PATTERN.test(joiningDate)) {
    throw new Error('Joining date must use YYYY-MM-DD format.');
  }
  if (!name || !email || !designation || !role || password.length < 6) {
    throw new Error('Please fill in all required employee fields (password min 6 chars).');
  }

  const usersSnap = await getDocs(collection(db, 'users'));
  const allUsers = usersSnap.docs.map(mapUserDoc);
  if (allUsers.some((e) => (e.employeeId || '').toUpperCase() === employeeId)) {
    throw new Error(`Employee ID ${employeeId} is already in use.`);
  }
  if (allUsers.some((e) => (e.email || '').toLowerCase() === email)) {
    throw new Error(`An employee with email ${email} already exists.`);
  }

  let newUid;
  try {
    newUid = await createEmployeeAuthUser(email, password);
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', newUid), {
      uid: newUid,
      employeeId,
      name,
      email,
      role,
      department,
      designation,
      joiningDate,
      status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.set(doc(db, 'directory', newUid), {
      uid: newUid,
      name,
      role,
      designation,
      status,
      updatedAt: serverTimestamp()
    });
    await batch.commit();
    const createdSnap = await getDoc(doc(db, 'users', newUid));
    return { employee: mapUserDoc(createdSnap) };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${newUid}`);
  }
}

export async function updateEmployee(uid, updates) {
  const name = clampString(updates.name, 100);
  const email = clampString(updates.email, 254).toLowerCase();
  const department = clampString(updates.department, 80);
  const designation = clampString(updates.designation, 80);
  const joiningDate = clampString(updates.joiningDate, 10);
  const status = updates.status === 'Inactive' ? 'Inactive' : 'Active';
  const hasRoleUpdate = typeof updates.role === 'string' && updates.role.trim() !== '';

  try {
    const existingSnap = await getDoc(doc(db, 'users', uid));
    if (!existingSnap.exists()) {
      throw new Error('Employee record not found.');
    }
    const current = mapUserDoc(existingSnap);
    const nextRole = hasRoleUpdate
      ? normalizeRoleValue(updates.role, current.role || 'employee')
      : (current.role || 'employee');

    if (auth.currentUser && uid === auth.currentUser.uid && nextRole !== current.role) {
      throw new Error('You cannot change your own role.');
    }

    const nextFields = {
      name: name || current.name,
      email: email || current.email,
      role: nextRole,
      department: department || current.department || 'General',
      designation: designation || current.designation,
      joiningDate: DATE_PATTERN.test(joiningDate)
        ? joiningDate
        : DATE_PATTERN.test(current.joiningDate)
          ? current.joiningDate
          : new Date().toISOString().slice(0, 10),
      status: updates.status ? status : current.status === 'Inactive' ? 'Inactive' : 'Active',
      updatedAt: serverTimestamp()
    };

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid), nextFields);
    batch.set(doc(db, 'directory', uid), {
      uid,
      name: nextFields.name,
      role: nextRole,
      designation: nextFields.designation || (isAdminRole(nextRole) ? 'Administrator' : 'Employee'),
      status: nextFields.status,
      updatedAt: serverTimestamp()
    });

    if (nextFields.name !== current.name) {
      const assignedSnap = await getDocs(query(collection(db, 'tasks'), where('assignedTo', '==', uid)));
      assignedSnap.docs.forEach((taskDoc) => {
        batch.update(taskDoc.ref, {
          assignedToName: nextFields.name,
          updatedAt: serverTimestamp()
        });
      });
    }

    await batch.commit();
    const updatedSnap = await getDoc(doc(db, 'users', uid));
    return { employee: mapUserDoc(updatedSnap) };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function sendPasswordReset(email) {
  const cleanEmail = clampString(email, 254).toLowerCase();
  if (!cleanEmail) {
    throw new Error('Please enter your email address.');
  }
  try {
    await sendPasswordResetEmail(auth, cleanEmail);
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') {
      throw new Error('No account found with this email address.');
    }
    throw new Error(formatFirebaseAuthError(err));
  }
}

export async function sendEmployeePasswordReset(email) {
  return sendPasswordReset(email);
}

export async function deleteEmployee(uid) {
  try {
    const assignedSnap = await getDocs(query(collection(db, 'tasks'), where('assignedTo', '==', uid)));
    const batch = writeBatch(db);
    assignedSnap.docs.forEach((taskDoc) => {
      batch.update(taskDoc.ref, {
        assignedTo: '',
        assignedToName: 'Unassigned',
        assignedEmployeeCode: '',
        updatedAt: serverTimestamp()
      });
    });
    batch.delete(doc(db, 'users', uid));
    batch.delete(doc(db, 'directory', uid));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
  }
}

export async function getEmployeeDetails(uid) {
  try {
    const [empSnap, taskSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDocs(query(collection(db, 'tasks'), where('assignedTo', '==', uid)))
    ]);
    if (!empSnap.exists()) {
      throw new Error('Employee not found.');
    }
    return {
      employee: mapUserDoc(empSnap),
      tasks: sortDescByCreatedAt(taskSnap.docs.map(mapTaskDoc))
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
}

export async function getNextTaskCode() {
  try {
    const snap = await getDocs(collection(db, 'tasks'));
    let maxNum = 0;
    snap.docs.forEach((d) => {
      const code = (d.data() && d.data().taskCode) || '';
      const m = /^TSK-(\d+)$/i.exec(code);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxNum) maxNum = n;
      }
    });
    return { nextTaskCode: `TSK-${String(maxNum + 1).padStart(3, '0')}` };
  } catch (_err) {
    return { nextTaskCode: 'TSK-001' };
  }
}

export async function createTask(payload, session) {
  const taskCode = clampString(payload.taskCode, 32).toUpperCase();
  const title = clampString(payload.title, 160);
  const description = clampString(payload.description, 4000);
  const assignedTo = clampString(payload.assignedTo, 128);
  const priority = ['Low', 'Medium', 'High'].includes(payload.priority) ? payload.priority : 'Medium';
  const status = ['To Do', 'In Progress', 'Review', 'Blocked', 'Completed'].includes(payload.status)
    ? payload.status
    : 'To Do';
  const startDate = clampString(payload.startDate, 10);
  const dueDate = clampString(payload.dueDate, 10);
  const progress = status === 'Completed' ? 100 : Math.max(0, Math.min(100, Number(payload.progress) || 0));

  if (!ID_PATTERN.test(taskCode)) {
    throw new Error('Task ID may only contain letters, numbers, hyphens, and underscores.');
  }
  if (!title || !description || !DATE_PATTERN.test(startDate) || !DATE_PATTERN.test(dueDate)) {
    throw new Error('Please complete all required task fields.');
  }
  if (dueDate < startDate) {
    throw new Error('Due date cannot be earlier than start date.');
  }

  let assignedToName = 'Unassigned';
  let assignedEmployeeCode = '';
  if (assignedTo) {
    try {
      const empSnap = await getDoc(doc(db, 'users', assignedTo));
      if (!empSnap.exists()) {
        throw new Error('Selected employee does not exist.');
      }
      const empData = mapUserDoc(empSnap);
      assignedToName = empData.name;
      assignedEmployeeCode = empData.employeeId;
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${assignedTo}`);
    }
  }

  const taskRef = doc(collection(db, 'tasks'));
  const taskPayload = {
    taskCode,
    title,
    description,
    assignedTo,
    assignedToName,
    assignedEmployeeCode,
    createdBy: session.uid,
    priority,
    status,
    startDate,
    dueDate,
    progress,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  try {
    await setDoc(taskRef, taskPayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tasks/${taskRef.id}`);
  }

  const actionText = assignedTo
    ? `Created task ${taskCode} (${priority} priority) and assigned to ${assignedToName}`
    : `Created unassigned task ${taskCode} (${priority} priority)`;

  try {
    await addDoc(collection(db, 'taskActivities'), {
      taskId: taskRef.id,
      assignedTo,
      taskOwnerId: session.uid,
      actorId: session.uid,
      actorName: clampString(session.name, 100),
      action: clampString(actionText, 400),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'taskActivities');
  }

  return { id: taskRef.id };
}

export async function updateTask(taskId, payload, session) {
  let existing;
  try {
    const snap = await getDoc(doc(db, 'tasks', taskId));
    if (!snap.exists()) throw new Error('Task not found.');
    existing = mapTaskDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `tasks/${taskId}`);
  }

  const title = clampString(payload.title, 160);
  const description = clampString(payload.description, 4000);
  const assignedTo = clampString(payload.assignedTo, 128);
  const priority = ['Low', 'Medium', 'High'].includes(payload.priority) ? payload.priority : existing.priority;
  const status = ['To Do', 'In Progress', 'Review', 'Blocked', 'Completed'].includes(payload.status)
    ? payload.status
    : existing.status;
  const startDate = clampString(payload.startDate, 10);
  const dueDate = clampString(payload.dueDate, 10);
  const progress = status === 'Completed' ? 100 : Math.max(0, Math.min(100, Number(payload.progress) || 0));

  if (!title || !description || !DATE_PATTERN.test(startDate) || !DATE_PATTERN.test(dueDate)) {
    throw new Error('Please fill in all required task fields.');
  }
  if (dueDate < startDate) {
    throw new Error('Due date cannot be earlier than start date.');
  }

  let assignedToName = 'Unassigned';
  let assignedEmployeeCode = '';
  if (assignedTo) {
    try {
      const empSnap = await getDoc(doc(db, 'users', assignedTo));
      if (!empSnap.exists()) throw new Error('Selected employee does not exist.');
      const emp = mapUserDoc(empSnap);
      assignedToName = emp.name;
      assignedEmployeeCode = emp.employeeId;
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${assignedTo}`);
    }
  }

  try {
    await updateDoc(doc(db, 'tasks', taskId), {
      title,
      description,
      assignedTo,
      assignedToName,
      assignedEmployeeCode,
      priority,
      status,
      startDate,
      dueDate,
      progress,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tasks/${taskId}`);
  }

  const reassigned = assignedTo !== existing.assignedTo;
  const actionText = reassigned
    ? assignedTo
      ? `Reassigned ${existing.taskCode} to ${assignedToName}`
      : `Unassigned ${existing.taskCode}`
    : `Updated task details (${status}, ${progress}%)`;

  try {
    await addDoc(collection(db, 'taskActivities'), {
      taskId,
      assignedTo,
      taskOwnerId: existing.createdBy,
      actorId: session.uid,
      actorName: clampString(session.name, 100),
      action: clampString(actionText, 400),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'taskActivities');
  }
}

export async function updateTaskProgress(taskId, { status, progress }, session) {
  let existing;
  try {
    const snap = await getDoc(doc(db, 'tasks', taskId));
    if (!snap.exists()) throw new Error('Task not found.');
    existing = mapTaskDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `tasks/${taskId}`);
  }

  const pct = status === 'Completed' ? 100 : Math.max(0, Math.min(100, Number(progress) || 0));

  try {
    await updateDoc(doc(db, 'tasks', taskId), {
      status,
      progress: pct,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tasks/${taskId}`);
  }

  try {
    await addDoc(collection(db, 'taskActivities'), {
      taskId,
      assignedTo: existing.assignedTo,
      taskOwnerId: existing.createdBy,
      actorId: session.uid,
      actorName: clampString(session.name, 100),
      action: clampString(`Updated status to ${status} (${pct}%)`, 400),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'taskActivities');
  }
}

export async function addTaskComment(taskId, rawMessage, session) {
  const message = clampString(rawMessage, 2000);
  if (!message) {
    throw new Error('Please enter a comment before submitting.');
  }

  let existing;
  try {
    const snap = await getDoc(doc(db, 'tasks', taskId));
    if (!snap.exists()) throw new Error('Task not found.');
    existing = mapTaskDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `tasks/${taskId}`);
  }

  try {
    await addDoc(collection(db, 'tasks', taskId, 'comments'), {
      taskId,
      authorId: session.uid,
      authorName: clampString(session.name, 100),
      authorRole: isAdminRole(session.role) ? 'admin' : 'employee',
      message,
      createdAt: serverTimestamp()
    });
    await updateDoc(doc(db, 'tasks', taskId), {
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tasks/${taskId}/comments`);
  }

  try {
    await addDoc(collection(db, 'taskActivities'), {
      taskId,
      assignedTo: existing.assignedTo,
      taskOwnerId: existing.createdBy,
      actorId: session.uid,
      actorName: clampString(session.name, 100),
      action: clampString(`Posted a comment: "${message.slice(0, 120)}"`, 400),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'taskActivities');
  }
}

export async function deleteTask(taskId) {
  try {
    const [commentsSnap, activitiesSnap] = await Promise.all([
      getDocs(collection(db, 'tasks', taskId, 'comments')),
      getDocs(query(collection(db, 'taskActivities'), where('taskId', '==', taskId)))
    ]);

    const batch = writeBatch(db);
    commentsSnap.docs.forEach((d) => batch.delete(d.ref));
    activitiesSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'tasks', taskId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tasks/${taskId}`);
  }
}

export async function exportWorkspace() {
  try {
    const [usersSnap, tasksSnap, activitiesSnap] = await Promise.all([
      getDocs(collection(db, 'users')),
      getDocs(collection(db, 'tasks')),
      getDocs(collection(db, 'taskActivities'))
    ]);
    return {
      exportedAt: new Date().toISOString(),
      projectId: firebaseConfig.projectId,
      users: usersSnap.docs.map(mapUserDoc),
      tasks: tasksSnap.docs.map(mapTaskDoc),
      taskActivities: activitiesSnap.docs.map(mapActivityDoc)
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'workspace-export');
  }
}

function generateUniqueMeetingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `MTG-${suffix}`;
}

function buildParticipantRoster(rawSelectedIds, directoryMembers, session) {
  const memberMap = new Map();
  (directoryMembers || []).forEach((m) => {
    if (m && m.uid) memberMap.set(m.uid, m);
  });
  if (session && session.uid && !memberMap.has(session.uid)) {
    memberMap.set(session.uid, {
      uid: session.uid,
      name: clampString(session.name, 100) || 'Team Member',
      role: clampString(session.role, 80) || 'employee',
      designation: clampString(session.designation, 80) || ''
    });
  }

  const uniqueIds = [];
  const seen = new Set();
  const pushId = (uid) => {
    const clean = clampString(uid, 128);
    if (clean && ID_PATTERN.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      uniqueIds.push(clean);
    }
  };

  if (session && session.uid) pushId(session.uid);
  (Array.isArray(rawSelectedIds) ? rawSelectedIds : []).forEach(pushId);

  const limitedIds = uniqueIds.slice(0, 50);
  const participantNames = limitedIds.map((uid) => {
    const m = memberMap.get(uid);
    const mName = m ? clampString(m.name, 100) : '';
    const selfName = session && session.uid === uid ? clampString(session.name, 100) : '';
    return mName || selfName || 'Participant';
  });
  const participantEntries = limitedIds.map((uid, idx) => {
    const m = memberMap.get(uid);
    return {
      uid,
      name: participantNames[idx],
      role: clampString(m && m.role, 80) || 'employee',
      designation: clampString(m && m.designation, 80) || ''
    };
  });

  return { participantIds: limitedIds, participantNames, participantEntries };
}

export async function createMeeting(payload, directoryMembers, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }
  const actorSession = { ...(session || {}), uid: actorUid };

  const title = clampString(payload && payload.title, 160);
  const agenda = clampString(payload && payload.agenda, 2000);
  const meetingDate = clampString(payload && payload.meetingDate, 10);
  const startTime = clampString(payload && payload.startTime, 5);
  const meetingType = payload && payload.meetingType === 'In-person' ? 'In-person' : 'Online';
  let meetUrl = meetingType === 'Online' ? clampString(payload && payload.meetUrl, 500) : '';
  if (meetUrl) {
    meetUrl = meetUrl.replace(/^https?:\/\//i, (m) => m.toLowerCase());
  }

  if (!title) {
    throw new Error('Meeting title is required.');
  }
  if (!DATE_PATTERN.test(meetingDate)) {
    throw new Error('Please choose a valid meeting date.');
  }
  if (!TIME_PATTERN.test(startTime)) {
    throw new Error('Please choose a valid start time.');
  }
  if (meetUrl && !/^https?:\/\/.+/.test(meetUrl)) {
    throw new Error('Online meeting link must start with https:// or http:// (or leave blank).');
  }

  const { participantIds, participantNames, participantEntries } = buildParticipantRoster(
    payload && payload.participantIds,
    directoryMembers,
    actorSession
  );

  const meetingCode = generateUniqueMeetingCode();
  const meetingRef = doc(collection(db, 'meetings'));
  const meetingPayload = {
    meetingCode,
    title,
    agenda,
    meetingDate,
    startTime,
    meetingType,
    meetUrl,
    status: 'Upcoming',
    createdBy: actorUid,
    createdByName: clampString(actorSession.name, 100) || participantNames[0] || 'Team Member',
    participantIds,
    participantNames,
    activeParticipantIds: [],
    startedAt: '',
    endedAt: '',
    isRecording: false,
    recordingStartedBy: '',
    recordingStartedByName: '',
    recordingConsentMessage: '',
    momStatus: 'none',
    momError: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  try {
    await setDoc(meetingRef, meetingPayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingRef.id}`);
  }

  try {
    const batch = writeBatch(db);
    participantEntries.forEach((p) => {
      batch.set(doc(db, 'meetings', meetingRef.id, 'participants', p.uid), {
        uid: p.uid,
        name: p.name,
        role: p.role,
        designation: p.designation,
        inRoom: false,
        hasJoined: false,
        joinedAt: '',
        leftAt: '',
        updatedAt: serverTimestamp()
      });
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingRef.id}/participants`);
  }

  return { id: meetingRef.id, meetingCode };
}

export async function updateMeeting(meetingId, payload, directoryMembers, session) {
  let existing;
  try {
    const snap = await getDoc(doc(db, 'meetings', meetingId));
    if (!snap.exists()) throw new Error('Meeting not found.');
    existing = mapMeetingDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`);
  }

  if (existing.status === 'Completed') {
    throw new Error('Completed meetings cannot be edited.');
  }

  const title = clampString(payload && payload.title, 160);
  const agenda = clampString(payload && payload.agenda, 2000);
  const meetingDate = clampString(payload && payload.meetingDate, 10);
  const startTime = clampString(payload && payload.startTime, 5);
  const meetingType = payload && payload.meetingType === 'In-person' ? 'In-person' : 'Online';
  let meetUrl = meetingType === 'Online' ? clampString(payload && payload.meetUrl, 500) : '';
  if (meetUrl) {
    meetUrl = meetUrl.replace(/^https?:\/\//i, (m) => m.toLowerCase());
  }

  if (!title || !DATE_PATTERN.test(meetingDate) || !TIME_PATTERN.test(startTime)) {
    throw new Error('Please fill in Meeting Title, Date, and Start Time.');
  }
  if (meetUrl && !/^https?:\/\/.+/.test(meetUrl)) {
    throw new Error('Online meeting link must start with https:// or http:// (or leave blank).');
  }

  // Ensure original creator stays in participantIds (required by Firestore invariant)
  const creatorMember = { uid: existing.createdBy, name: existing.createdByName || 'Organizer', role: 'employee', designation: '' };
  const mergedDirectory = [creatorMember, ...(directoryMembers || [])];
  const roster = buildParticipantRoster(
    [existing.createdBy, ...(Array.isArray(payload.participantIds) ? payload.participantIds : [])],
    mergedDirectory,
    session
  );

  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      title,
      agenda,
      meetingDate,
      startTime,
      meetingType,
      meetUrl,
      participantIds: roster.participantIds,
      participantNames: roster.participantNames,
      updatedAt: serverTimestamp()
    });

    const existingPartsSnap = await getDocs(collection(db, 'meetings', meetingId, 'participants'));
    const existingIds = new Set(existingPartsSnap.docs.map((d) => d.id));
    const nextIds = new Set(roster.participantIds);
    const batch = writeBatch(db);

    roster.participantEntries.forEach((p) => {
      if (!existingIds.has(p.uid)) {
        batch.set(doc(db, 'meetings', meetingId, 'participants', p.uid), {
          uid: p.uid,
          name: p.name,
          role: p.role,
          designation: p.designation,
          inRoom: false,
          hasJoined: false,
          joinedAt: '',
          leftAt: '',
          updatedAt: serverTimestamp()
        });
      }
    });
    existingPartsSnap.docs.forEach((d) => {
      if (!nextIds.has(d.id)) {
        batch.delete(d.ref);
      }
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

export async function joinMeetingRoom(meetingId, session) {
  const nowIso = new Date().toISOString();
  let existing;
  try {
    const snap = await getDoc(doc(db, 'meetings', meetingId));
    if (!snap.exists()) throw new Error('Meeting not found.');
    existing = mapMeetingDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`);
  }

  if (existing.status === 'Completed') {
    throw new Error('This meeting has already been completed.');
  }

  const nextActive = Array.from(new Set([...(existing.activeParticipantIds || []), session.uid]));

  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      activeParticipantIds: nextActive,
      status: 'Ongoing',
      startedAt: existing.startedAt || nowIso,
      updatedAt: serverTimestamp()
    });

    const partRef = doc(db, 'meetings', meetingId, 'participants', session.uid);
    const partSnap = await getDoc(partRef);
    if (partSnap.exists()) {
      await updateDoc(partRef, {
        inRoom: true,
        hasJoined: true,
        joinedAt: nowIso,
        leftAt: '',
        updatedAt: serverTimestamp()
      });
    } else {
      await setDoc(partRef, {
        uid: session.uid,
        name: clampString(session.name, 100) || 'Participant',
        role: clampString(session.role, 80) || 'employee',
        designation: clampString(session.designation, 80) || '',
        inRoom: true,
        hasJoined: true,
        joinedAt: nowIso,
        leftAt: '',
        updatedAt: serverTimestamp()
      });
    }

    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: session.uid,
      senderName: clampString(session.name, 100) || 'Participant',
      senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
      kind: 'system',
      text: `${clampString(session.name, 80) || 'Participant'} joined the meeting room.`,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

export async function leaveMeetingRoom(meetingId, session) {
  const nowIso = new Date().toISOString();
  let existing;
  try {
    const snap = await getDoc(doc(db, 'meetings', meetingId));
    if (!snap.exists()) throw new Error('Meeting not found.');
    existing = mapMeetingDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`);
  }

  if (existing.status === 'Completed') {
    return { autoCompleted: false, alreadyCompleted: true };
  }

  const nextActive = (existing.activeParticipantIds || []).filter((uid) => uid !== session.uid);
  const autoCompleted = nextActive.length === 0;

  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: session.uid,
      senderName: clampString(session.name, 100) || 'Participant',
      senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
      kind: 'system',
      text: autoCompleted
        ? `${clampString(session.name, 80) || 'Participant'} left the room. All participants have left; meeting marked Completed.`
        : `${clampString(session.name, 80) || 'Participant'} left the meeting room.`,
      createdAt: serverTimestamp()
    });

    const partRef = doc(db, 'meetings', meetingId, 'participants', session.uid);
    const partSnap = await getDoc(partRef);
    if (partSnap.exists()) {
      await updateDoc(partRef, {
        inRoom: false,
        leftAt: nowIso,
        updatedAt: serverTimestamp()
      });
    }

    const stopRec = autoCompleted || existing.recordingStartedBy === session.uid;
    await updateDoc(doc(db, 'meetings', meetingId), {
      activeParticipantIds: nextActive,
      status: autoCompleted ? 'Completed' : existing.status,
      endedAt: autoCompleted ? nowIso : existing.endedAt || '',
      isRecording: stopRec ? false : existing.isRecording,
      recordingStartedBy: stopRec ? '' : existing.recordingStartedBy || '',
      recordingStartedByName: stopRec ? '' : existing.recordingStartedByName || '',
      recordingConsentMessage: stopRec ? '' : existing.recordingConsentMessage || '',
      updatedAt: serverTimestamp()
    });

    return { autoCompleted, alreadyCompleted: false };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

export async function endMeetingRoom(meetingId, session) {
  const nowIso = new Date().toISOString();
  let existing;
  try {
    const snap = await getDoc(doc(db, 'meetings', meetingId));
    if (!snap.exists()) throw new Error('Meeting not found.');
    existing = mapMeetingDoc(snap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`);
  }

  if (existing.status === 'Completed') {
    return { alreadyCompleted: true };
  }

  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: session.uid,
      senderName: clampString(session.name, 100) || 'Participant',
      senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
      kind: 'system',
      text: `${clampString(session.name, 80) || 'Participant'} ended the meeting.`,
      createdAt: serverTimestamp()
    });

    // Update current user's own presence doc (plus all others if Admin or creator)
    try {
      if (isAdminRole(session.role) || existing.createdBy === session.uid) {
        const partsSnap = await getDocs(collection(db, 'meetings', meetingId, 'participants'));
        const batch = writeBatch(db);
        partsSnap.docs.forEach((d) => {
          if (d.data().inRoom) {
            batch.update(d.ref, {
              inRoom: false,
              leftAt: nowIso,
              updatedAt: serverTimestamp()
            });
          }
        });
        await batch.commit();
      } else {
        const selfPartRef = doc(db, 'meetings', meetingId, 'participants', session.uid);
        const selfSnap = await getDoc(selfPartRef);
        if (selfSnap.exists() && selfSnap.data().inRoom) {
          await updateDoc(selfPartRef, {
            inRoom: false,
            leftAt: nowIso,
            updatedAt: serverTimestamp()
          });
        }
      }
    } catch (_presenceErr) {
      // Non-fatal if another user's presence could not be touched
    }

    await updateDoc(doc(db, 'meetings', meetingId), {
      status: 'Completed',
      activeParticipantIds: [],
      endedAt: nowIso,
      isRecording: false,
      recordingStartedBy: '',
      recordingStartedByName: '',
      recordingConsentMessage: '',
      updatedAt: serverTimestamp()
    });
    return { alreadyCompleted: false };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

export async function sendMeetingMessage(meetingId, text, session) {
  const cleanText = clampString(text, 2000);
  if (!cleanText) {
    throw new Error('Please enter a message before sending.');
  }
  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: session.uid,
      senderName: clampString(session.name, 100) || 'Participant',
      senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
      kind: 'chat',
      text: cleanText,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingId}/messages`);
  }
}

export async function startMeetingRecording(meetingId, session) {
  const speakerName = clampString(session.name, 100) || 'Participant';
  const consentMessage = `${speakerName} started audio recording & transcription (all participants informed).`;
  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      isRecording: true,
      recordingStartedBy: session.uid,
      recordingStartedByName: speakerName,
      recordingConsentMessage: consentMessage,
      updatedAt: serverTimestamp()
    });
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: session.uid,
      senderName: speakerName,
      senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
      kind: 'system',
      text: consentMessage,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

export async function stopMeetingRecording(meetingId, session) {
  const speakerName = clampString(session.name, 100) || 'Participant';
  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      isRecording: false,
      recordingStartedBy: '',
      recordingStartedByName: '',
      recordingConsentMessage: '',
      updatedAt: serverTimestamp()
    });
    const snap = await getDoc(doc(db, 'meetings', meetingId));
    if (snap.exists() && snap.data().status !== 'Completed') {
      await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
        meetingId,
        senderId: session.uid,
        senderName: speakerName,
        senderRole: isAdminRole(session.role) ? 'admin' : 'employee',
        kind: 'system',
        text: `${speakerName} stopped audio recording.`,
        createdAt: serverTimestamp()
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `meetings/${meetingId}`);
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export async function transcribeAndSaveSegment(meetingId, audioBlob, durationSec, session) {
  if (!audioBlob || audioBlob.size === 0) {
    return { saved: false, emptySpeech: true };
  }

  const audioBase64 = await blobToBase64(audioBlob);
  const idToken = await getIdToken();

  const resp = await fetch('/api/meetings/transcribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({
      audioBase64,
      mimeType: audioBlob.type || 'audio/webm'
    })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || 'Speech-to-text transcription failed.');
  }

  const text = clampString(data.text, 10000);
  if (!text) {
    return { saved: false, emptySpeech: true };
  }

  try {
    await addDoc(collection(db, 'meetings', meetingId, 'transcripts'), {
      meetingId,
      speakerId: session.uid,
      speakerName: clampString(session.name, 100) || 'Participant',
      text,
      recordedAt: new Date().toISOString(),
      durationSec: Math.max(0, Math.min(7200, Math.round(Number(durationSec) || 0))),
      source: 'gemini-3.5-transcribe',
      createdAt: serverTimestamp()
    });
    return { saved: true, text };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingId}/transcripts`);
  }
}

export async function generateAndSaveMeetingMom(meetingId, session) {
  let meeting;
  try {
    const mSnap = await getDoc(doc(db, 'meetings', meetingId));
    if (!mSnap.exists()) throw new Error('Meeting not found.');
    meeting = mapMeetingDoc(mSnap);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`);
  }

  if (meeting.status !== 'Completed') {
    throw new Error('Meeting must be completed before generating Minutes of Meeting (MoM).');
  }

  await updateDoc(doc(db, 'meetings', meetingId), {
    momStatus: 'generating',
    momError: '',
    updatedAt: serverTimestamp()
  });

  try {
    const transcriptSnap = await getDocs(
      query(collection(db, 'meetings', meetingId, 'transcripts'), orderBy('createdAt', 'asc'))
    );
    const segments = transcriptSnap.docs
      .map(mapMeetingTranscriptDoc)
      .filter((s) => s.text && s.text.trim().length > 0);

    if (segments.length === 0) {
      const unavailableMsg =
        'Minutes of Meeting (MoM) cannot be generated because no meeting transcript is available.';
      await updateDoc(doc(db, 'meetings', meetingId), {
        momStatus: 'unavailable',
        momError: unavailableMsg,
        updatedAt: serverTimestamp()
      });
      return { ok: false, reason: 'unavailable', message: unavailableMsg };
    }

    const idToken = await getIdToken();
    const resp = await fetch('/api/meetings/generate-mom', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        title: meeting.title,
        agenda: meeting.agenda,
        meetingDate: meeting.meetingDate,
        startTime: meeting.startTime,
        meetingType: meeting.meetingType,
        participants: meeting.participantNames,
        transcriptSegments: segments.map((s) => ({
          speakerName: s.speakerName,
          text: s.text,
          recordedAt: s.recordedAt
        }))
      })
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.mom) {
      throw new Error(data.error || 'Could not generate Minutes of Meeting.');
    }

    const mom = data.mom;
    await setDoc(doc(db, 'meetings', meetingId, 'mom', 'latest'), {
      meetingId,
      meetingTitle: clampString(mom.meetingTitle || meeting.title, 160),
      meetingDateTime: clampString(mom.meetingDateTime, 120) || `${meeting.meetingDate} ${meeting.startTime}`,
      participants:
        Array.isArray(mom.participants) && mom.participants.length > 0
          ? mom.participants.slice(0, 50)
          : meeting.participantNames.length > 0
            ? meeting.participantNames
            : ['Not listed'],
      agenda: clampString(mom.agenda || meeting.agenda, 2000) || 'Not discussed',
      keyDiscussionPoints:
        Array.isArray(mom.keyDiscussionPoints) && mom.keyDiscussionPoints.length > 0
          ? mom.keyDiscussionPoints.slice(0, 50)
          : ['Not discussed'],
      importantDecisions:
        Array.isArray(mom.importantDecisions) && mom.importantDecisions.length > 0
          ? mom.importantDecisions.slice(0, 50)
          : ['Not discussed'],
      suggestions:
        Array.isArray(mom.suggestions) && mom.suggestions.length > 0
          ? mom.suggestions.slice(0, 50)
          : ['Not discussed'],
      actionItems: Array.isArray(mom.actionItems) ? mom.actionItems.slice(0, 50) : [],
      deadlines:
        Array.isArray(mom.deadlines) && mom.deadlines.length > 0
          ? mom.deadlines.slice(0, 50)
          : ['Not discussed'],
      nextMeetingDate: clampString(mom.nextMeetingDate, 200) || 'Not discussed',
      meetingSummary: clampString(mom.meetingSummary, 4000) || 'Generated from recorded transcript.',
      transcriptWordCount: Number(mom.transcriptWordCount || 0),
      generatedByUid: session.uid,
      generatedByName: clampString(session.name, 100) || 'Participant',
      generatedAt: serverTimestamp()
    });

    await updateDoc(doc(db, 'meetings', meetingId), {
      momStatus: 'generated',
      momError: '',
      updatedAt: serverTimestamp()
    });

    return { ok: true };
  } catch (err) {
    const errMsg = clampString(err && err.message ? err.message : 'Could not generate MoM.', 500);
    try {
      await updateDoc(doc(db, 'meetings', meetingId), {
        momStatus: 'error',
        momError: errMsg,
        updatedAt: serverTimestamp()
      });
    } catch (_ignore) {
      // ignore status rollback error
    }
    throw err;
  }
}

export async function deleteMeeting(meetingId) {
  try {
    const [partsSnap, msgsSnap, transSnap, momSnap] = await Promise.all([
      getDocs(collection(db, 'meetings', meetingId, 'participants')),
      getDocs(collection(db, 'meetings', meetingId, 'messages')),
      getDocs(collection(db, 'meetings', meetingId, 'transcripts')),
      getDocs(collection(db, 'meetings', meetingId, 'mom'))
    ]);
    const allRefs = [
      ...partsSnap.docs.map((d) => d.ref),
      ...msgsSnap.docs.map((d) => d.ref),
      ...transSnap.docs.map((d) => d.ref),
      ...momSnap.docs.map((d) => d.ref),
      doc(db, 'meetings', meetingId)
    ];
    for (let i = 0; i < allRefs.length; i += 400) {
      const batch = writeBatch(db);
      allRefs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `meetings/${meetingId}`);
  }
}

export const API = {
  DEFAULT_MEET_URL,
  getAuthStatus,
  setupAdmin,
  login,
  logout,
  getMe,
  refreshUserProfile,
  subscribeCurrentUser,
  updateCurrentProfile,
  computeEmployeeStats,
  computeDashboardCounts,
  syncDirectoryMember,
  syncAllUsersToDirectory,
  subscribeDirectory,
  subscribeUsers,
  subscribeEmployees,
  subscribeTasks,
  subscribeMeetings,
  subscribeMeetingRoom,
  subscribeTaskDetails,
  listEmployees,
  getNextEmployeeId,
  createEmployee,
  updateEmployee,
  sendPasswordReset,
  sendEmployeePasswordReset,
  deleteEmployee,
  getEmployeeDetails,
  getNextTaskCode,
  createTask,
  updateTask,
  updateTaskProgress,
  addTaskComment,
  deleteTask,
  exportWorkspace,
  createMeeting,
  updateMeeting,
  joinMeetingRoom,
  leaveMeetingRoom,
  endMeetingRoom,
  sendMeetingMessage,
  startMeetingRecording,
  stopMeetingRecording,
  transcribeAndSaveSegment,
  generateAndSaveMeetingMom,
  deleteMeeting
};

window.CTM = window.CTM || {};
window.CTM.API = API;
