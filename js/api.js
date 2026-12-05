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

async function fetchDocFresh(docRef) {
  try {
    return await getDocFromServer(docRef);
  } catch (err) {
    const code = err && err.code ? err.code : '';
    const msg = err && err.message ? err.message : '';
    if (code === 'unavailable' || msg.includes('offline')) {
      return await getDoc(docRef);
    }
    throw err;
  }
}

async function fetchUserDocFresh(uid) {
  return fetchDocFresh(doc(db, 'users', uid));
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
      else handleFirestoreError(err, OperationType.LIST, 'meetings', 'subscribeMeetings');
    }
  );
}

export function subscribeMeetingRoom(meetingId, onData, onError) {
  const meetingPath = `meetings/${meetingId}`;
  const participantsPath = `meetings/${meetingId}/participants`;
  const messagesPath = `meetings/${meetingId}/messages`;

  let meetingState = undefined;
  let participantsState = [];
  let messagesState = [];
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
      // Transcripts and MoM are session-only (held in browser memory, never read from Firestore)
      transcripts: [],
      mom: null
    });
  };

  const reportListenerError = (err, operationType, path) => {
    try {
      handleFirestoreError(err, operationType, path, 'subscribeMeetingRoom');
    } catch (wrappedErr) {
      if (wrappedErr && typeof wrappedErr === 'object') {
        wrappedErr.firestorePath = path;
        wrappedErr.operationType = operationType;
        wrappedErr.functionName = 'subscribeMeetingRoom';
      }
      if (typeof onError === 'function') {
        onError(wrappedErr);
      } else {
        throw wrappedErr;
      }
    }
  };

  const unsubMeeting = onSnapshot(
    doc(db, 'meetings', meetingId),
    (snap) => {
      meetingLoaded = true;
      meetingState = snap.exists() ? mapMeetingDoc(snap) : null;
      emit();
    },
    (err) => {
      reportListenerError(err, OperationType.GET, meetingPath);
    }
  );

  const unsubParticipants = onSnapshot(
    collection(db, 'meetings', meetingId, 'participants'),
    (snap) => {
      participantsState = snap.docs.map(mapMeetingParticipantDoc);
      emit();
    },
    (err) => {
      reportListenerError(err, OperationType.LIST, participantsPath);
    }
  );

  const unsubMessages = onSnapshot(
    query(collection(db, 'meetings', meetingId, 'messages'), orderBy('createdAt', 'asc')),
    (snap) => {
      messagesState = snap.docs.map(mapMeetingMessageDoc);
      emit();
    },
    (err) => {
      reportListenerError(err, OperationType.LIST, messagesPath);
    }
  );

  return () => {
    unsubMeeting();
    unsubParticipants();
    unsubMessages();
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
  if (role !== 'admin' && role !== 'employee') {
    throw new Error('Role must be "admin" or "employee".');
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

    if (nextRole !== 'admin' && nextRole !== 'employee') {
      throw new Error('Role must be "admin" or "employee".');
    }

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
  if (session && session.uid) {
    const existingMember = memberMap.get(session.uid);
    memberMap.set(session.uid, {
      uid: session.uid,
      name: clampString(session.name, 100) || (existingMember && clampString(existingMember.name, 100)) || 'Team Member',
      role: normalizeRoleValue(session.role, (existingMember && existingMember.role) || 'employee'),
      designation:
        typeof session.designation === 'string' && session.designation.trim() !== ''
          ? clampString(session.designation, 80)
          : session.designation === ''
            ? ''
            : clampString(existingMember && existingMember.designation, 80) || ''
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
    return selfName || mName || 'Participant';
  });
  const participantEntries = limitedIds.map((uid, idx) => {
    const m = memberMap.get(uid);
    return {
      uid,
      name: participantNames[idx],
      role: isAdminRole(m && m.role) ? 'admin' : 'employee',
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
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingRef.id}`, 'createMeeting');
  }

  try {
    for (let i = 0; i < participantEntries.length; i += 10) {
      const batch = writeBatch(db);
      participantEntries.slice(i, i + 10).forEach((p) => {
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
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingRef.id}/participants`, 'createMeeting');
  }

  return { id: meetingRef.id, meetingCode };
}

const REQUIRED_MEETING_FIELDS = [
  'meetingCode',
  'title',
  'agenda',
  'meetingDate',
  'startTime',
  'meetingType',
  'meetUrl',
  'status',
  'createdBy',
  'createdByName',
  'participantIds',
  'participantNames',
  'activeParticipantIds',
  'startedAt',
  'endedAt',
  'isRecording',
  'recordingStartedBy',
  'recordingStartedByName',
  'recordingConsentMessage',
  'momStatus',
  'momError',
  'createdAt',
  'updatedAt'
];

function isFirestoreTimestampValue(val) {
  return Boolean(val && typeof val === 'object' && typeof val.toDate === 'function');
}

function inspectMeetingDocCompatibility(raw, meetingId) {
  const issues = [];
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Meeting document meetings/${meetingId} has invalid data.`);
  }

  const missingKeys = REQUIRED_MEETING_FIELDS.filter((k) => !(k in raw));
  if (missingKeys.length > 0) {
    issues.push(`missing required field(s): ${missingKeys.join(', ')}`);
  }

  const extraKeys = Object.keys(raw).filter((k) => !REQUIRED_MEETING_FIELDS.includes(k));
  if (extraKeys.length > 0) {
    issues.push(`unexpected field(s): ${extraKeys.join(', ')}`);
  }

  if (typeof raw.meetingCode !== 'string' || !ID_PATTERN.test(raw.meetingCode) || raw.meetingCode.length > 32) {
    issues.push('invalid meetingCode');
  }
  if (typeof raw.title !== 'string' || raw.title.length < 1 || raw.title.length > 160) {
    issues.push('invalid title');
  }
  if (typeof raw.agenda !== 'string' || raw.agenda.length > 2000) {
    issues.push('invalid agenda');
  }
  if (typeof raw.meetingDate !== 'string' || !DATE_PATTERN.test(raw.meetingDate)) {
    issues.push('invalid meetingDate');
  }
  if (typeof raw.startTime !== 'string' || !TIME_PATTERN.test(raw.startTime)) {
    issues.push('invalid startTime');
  }
  if (raw.meetingType !== 'Online' && raw.meetingType !== 'In-person') {
    issues.push('invalid meetingType');
  }
  if (typeof raw.meetUrl !== 'string' || raw.meetUrl.length > 500 || (raw.meetUrl !== '' && !/^https?:\/\/.+/.test(raw.meetUrl))) {
    issues.push('invalid meetUrl');
  }
  if (raw.status !== 'Upcoming' && raw.status !== 'Ongoing' && raw.status !== 'Completed') {
    issues.push(`invalid status (${String(raw.status)})`);
  }
  if (typeof raw.createdBy !== 'string' || !ID_PATTERN.test(raw.createdBy) || raw.createdBy.length > 128) {
    issues.push('invalid createdBy');
  }
  if (typeof raw.createdByName !== 'string' || raw.createdByName.length < 1 || raw.createdByName.length > 100) {
    issues.push('invalid createdByName');
  }
  if (
    !Array.isArray(raw.participantIds) ||
    raw.participantIds.length < 1 ||
    raw.participantIds.length > 50 ||
    typeof raw.participantIds[0] !== 'string' ||
    !raw.participantIds.includes(raw.createdBy)
  ) {
    issues.push('invalid participantIds');
  }
  if (
    !Array.isArray(raw.participantNames) ||
    raw.participantNames.length < 1 ||
    raw.participantNames.length > 50 ||
    typeof raw.participantNames[0] !== 'string' ||
    (Array.isArray(raw.participantIds) && raw.participantNames.length !== raw.participantIds.length)
  ) {
    issues.push('invalid participantNames');
  }
  if (
    !Array.isArray(raw.activeParticipantIds) ||
    raw.activeParticipantIds.length > 50 ||
    (raw.activeParticipantIds.length > 0 && typeof raw.activeParticipantIds[0] !== 'string')
  ) {
    issues.push('invalid activeParticipantIds');
  }
  if (typeof raw.startedAt !== 'string' || raw.startedAt.length > 40) {
    issues.push('startedAt must be a string (<= 40 chars)');
  }
  if (typeof raw.endedAt !== 'string' || raw.endedAt.length > 40) {
    issues.push('endedAt must be a string (<= 40 chars)');
  }
  if (typeof raw.isRecording !== 'boolean') {
    issues.push('invalid isRecording');
  }
  if (
    typeof raw.recordingStartedBy !== 'string' ||
    raw.recordingStartedBy.length > 128 ||
    (raw.recordingStartedBy !== '' && !ID_PATTERN.test(raw.recordingStartedBy))
  ) {
    issues.push('invalid recordingStartedBy');
  }
  if (typeof raw.recordingStartedByName !== 'string' || raw.recordingStartedByName.length > 100) {
    issues.push('invalid recordingStartedByName');
  }
  if (typeof raw.recordingConsentMessage !== 'string' || raw.recordingConsentMessage.length > 300) {
    issues.push('invalid recordingConsentMessage');
  }
  if (!['none', 'generating', 'generated', 'unavailable', 'error'].includes(raw.momStatus)) {
    issues.push(`invalid momStatus (${String(raw.momStatus)})`);
  }
  if (typeof raw.momError !== 'string' || raw.momError.length > 500) {
    issues.push('invalid momError');
  }
  if (!isFirestoreTimestampValue(raw.createdAt)) {
    issues.push('createdAt must be a Firestore Timestamp');
  }
  if (!isFirestoreTimestampValue(raw.updatedAt)) {
    issues.push('updatedAt must be a Firestore Timestamp');
  }

  if (issues.length > 0) {
    throw new Error(
      `Meeting document meetings/${meetingId} does not match Firestore schema rules (${issues.join('; ')}).`
    );
  }
}

export async function updateMeeting(meetingId, payload, directoryMembers, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }

  const meetingPath = `meetings/${meetingId}`;
  const participantsPath = `meetings/${meetingId}/participants`;
  let existingSnap;
  try {
    existingSnap = await getDoc(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'updateMeeting');
  }
  if (!existingSnap.exists()) {
    throw new Error('Meeting not found.');
  }
  const existingRaw = existingSnap.data() || {};
  const existing = mapMeetingDoc(existingSnap);

  if (existing.status === 'Completed' || existingRaw.status === 'Completed') {
    throw new Error('Completed meetings cannot be edited.');
  }
  if (!isAdminRole(session && session.role) && existingRaw.createdBy !== actorUid) {
    throw new Error('Only an Administrator or the meeting organizer can edit this meeting.');
  }
  inspectMeetingDocCompatibility(existingRaw, meetingId);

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
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, meetingPath, 'updateMeeting');
  }

  let existingPartsSnap;
  try {
    existingPartsSnap = await getDocs(collection(db, 'meetings', meetingId, 'participants'));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, participantsPath, 'updateMeeting');
  }

  const existingIds = new Set(existingPartsSnap.docs.map((d) => d.id));
  const nextIds = new Set(roster.participantIds);

  const toCreate = roster.participantEntries.filter((p) => !existingIds.has(p.uid));
  try {
    for (let i = 0; i < toCreate.length; i += 10) {
      const createBatch = writeBatch(db);
      toCreate.slice(i, i + 10).forEach((p) => {
        createBatch.set(doc(db, 'meetings', meetingId, 'participants', p.uid), {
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
      await createBatch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, participantsPath, 'updateMeeting');
  }

  const toDelete = existingPartsSnap.docs.filter((d) => !nextIds.has(d.id));
  if (toDelete.length > 0) {
    try {
      const deleteBatch = writeBatch(db);
      toDelete.forEach((d) => deleteBatch.delete(d.ref));
      await deleteBatch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, participantsPath, 'updateMeeting');
    }
  }
}

export async function joinMeetingRoom(meetingId, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }

  const nowIso = new Date().toISOString();
  const meetingPath = `meetings/${meetingId}`;
  const participantPath = `meetings/${meetingId}/participants/${actorUid}`;
  const userPath = `users/${actorUid}`;

  let existingSnap;
  try {
    existingSnap = await fetchDocFresh(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'joinMeetingRoom');
  }
  if (!existingSnap.exists()) {
    throw new Error('Meeting not found.');
  }

  const existingRaw = existingSnap.data() || {};
  const existing = mapMeetingDoc(existingSnap);

  if (existing.status === 'Completed' || existingRaw.status === 'Completed') {
    throw new Error('This meeting has already been completed.');
  }

  const rawParticipantIds = Array.isArray(existingRaw.participantIds) ? existingRaw.participantIds : [];
  if (!rawParticipantIds.includes(actorUid)) {
    throw new Error(
      'You are not listed as an invited participant for this meeting. Ask the meeting organizer or an Admin to add you before joining.'
    );
  }

  inspectMeetingDocCompatibility(existingRaw, meetingId);

  let userSnap;
  try {
    userSnap = await fetchUserDocFresh(actorUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath, 'joinMeetingRoom');
  }
  if (!userSnap.exists()) {
    throw new Error(`Your user profile (${userPath}) was not found in Firestore.`);
  }
  const rawUser = userSnap.data() || {};
  if (rawUser.status !== 'Active') {
    throw new Error(
      `Your account status is "${String(rawUser.status || 'missing')}" — Firestore rules require status == "Active".`
    );
  }

  const partRef = doc(db, 'meetings', meetingId, 'participants', actorUid);
  let partSnap;
  try {
    partSnap = await fetchDocFresh(partRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, participantPath, 'joinMeetingRoom');
  }

  // Match Firestore rule identity invariants exactly (role == 'admin' / 'employee', exact userDoc name & designation)
  const exactRole = rawUser.role === 'admin' ? 'admin' : 'employee';
  const exactName =
    typeof rawUser.name === 'string' && rawUser.name.length >= 1 && rawUser.name.length <= 100
      ? rawUser.name
      : clampString(session && session.name, 100) || 'Participant';
  const exactDesignation =
    typeof rawUser.designation === 'string'
      ? rawUser.designation.slice(0, 80)
      : clampString(session && session.designation, 80) || '';

  const rawActiveIds = Array.isArray(existingRaw.activeParticipantIds)
    ? existingRaw.activeParticipantIds
    : [];
  const nextActive = Array.from(
    new Set(rawActiveIds.includes(actorUid) ? rawActiveIds : [...rawActiveIds, actorUid])
  );

  // Preserve raw Firestore startedAt value when non-empty to satisfy rule equality check
  const rawStartedAt = existingRaw.startedAt;
  const nextStartedAt =
    rawStartedAt === undefined || rawStartedAt === null || rawStartedAt === ''
      ? nowIso
      : rawStartedAt;

  const msgRef = doc(collection(db, 'meetings', meetingId, 'messages'));
  const messagePath = `meetings/${meetingId}/messages/${msgRef.id}`;
  const partAction = partSnap.exists() ? 'update' : 'create';

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'meetings', meetingId), {
      activeParticipantIds: nextActive,
      status: 'Ongoing',
      startedAt: nextStartedAt,
      updatedAt: serverTimestamp()
    });

    if (partSnap.exists()) {
      batch.update(partRef, {
        inRoom: true,
        hasJoined: true,
        joinedAt: nowIso,
        leftAt: '',
        updatedAt: serverTimestamp()
      });
    } else {
      batch.set(partRef, {
        uid: actorUid,
        name: exactName,
        role: exactRole,
        designation: exactDesignation,
        inRoom: true,
        hasJoined: true,
        joinedAt: nowIso,
        leftAt: '',
        updatedAt: serverTimestamp()
      });
    }

    batch.set(msgRef, {
      meetingId,
      senderId: actorUid,
      senderName: exactName,
      senderRole: exactRole,
      kind: 'system',
      text: `${clampString(exactName, 80) || 'Participant'} joined the meeting room.`,
      createdAt: serverTimestamp()
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.WRITE,
      `${meetingPath} [meeting:update, participant:${partAction} (${participantPath}), message:create (${messagePath})]`,
      'joinMeetingRoom',
      {
        userStatus: rawUser.status || null,
        userRole: rawUser.role || null,
        inParticipantIds: rawParticipantIds.includes(actorUid),
        wasInActiveIds: rawActiveIds.includes(actorUid),
        existingStatus: existingRaw.status || null
      }
    );
  }
}

export async function leaveMeetingRoom(meetingId, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }

  const nowIso = new Date().toISOString();
  const meetingPath = `meetings/${meetingId}`;
  const messagesPath = `meetings/${meetingId}/messages`;
  const participantPath = `meetings/${meetingId}/participants/${actorUid}`;
  const userPath = `users/${actorUid}`;

  let existingSnap;
  try {
    existingSnap = await fetchDocFresh(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'leaveMeetingRoom');
  }
  if (!existingSnap.exists()) {
    throw new Error('Meeting not found.');
  }

  const existingRaw = existingSnap.data() || {};
  const existing = mapMeetingDoc(existingSnap);

  if (existing.status === 'Completed' || existingRaw.status === 'Completed') {
    return { autoCompleted: false, alreadyCompleted: true };
  }

  const rawParticipantIds = Array.isArray(existingRaw.participantIds) ? existingRaw.participantIds : [];
  const rawActiveIds = Array.isArray(existingRaw.activeParticipantIds)
    ? existingRaw.activeParticipantIds
    : [];

  if (!rawParticipantIds.includes(actorUid) || !rawActiveIds.includes(actorUid)) {
    throw new Error('You are not currently an active participant inside this meeting room.');
  }

  inspectMeetingDocCompatibility(existingRaw, meetingId);

  let userSnap;
  try {
    userSnap = await fetchUserDocFresh(actorUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath, 'leaveMeetingRoom');
  }
  if (!userSnap.exists()) {
    throw new Error(`Your user profile (${userPath}) was not found in Firestore.`);
  }
  const rawUser = userSnap.data() || {};
  if (rawUser.status !== 'Active') {
    throw new Error(
      `Your account status is "${String(rawUser.status || 'missing')}" — Firestore rules require status == "Active".`
    );
  }

  const exactRole = rawUser.role === 'admin' ? 'admin' : 'employee';
  const exactName =
    typeof rawUser.name === 'string' && rawUser.name.length >= 1 && rawUser.name.length <= 100
      ? rawUser.name
      : clampString(session && session.name, 100) || 'Participant';

  const nextActive = rawActiveIds.filter((uid) => uid !== actorUid);
  const autoCompleted = nextActive.length === 0;
  const stopRec = autoCompleted || existingRaw.recordingStartedBy === actorUid;

  // Required meeting document update FIRST, completely isolated from optional message/presence writes
  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      activeParticipantIds: nextActive,
      status: autoCompleted ? 'Completed' : existingRaw.status,
      endedAt: autoCompleted ? nowIso : (typeof existingRaw.endedAt === 'string' ? existingRaw.endedAt : ''),
      isRecording: stopRec ? false : Boolean(existingRaw.isRecording),
      recordingStartedBy: stopRec ? '' : (typeof existingRaw.recordingStartedBy === 'string' ? existingRaw.recordingStartedBy : ''),
      recordingStartedByName: stopRec ? '' : (typeof existingRaw.recordingStartedByName === 'string' ? existingRaw.recordingStartedByName : ''),
      recordingConsentMessage: stopRec ? '' : (typeof existingRaw.recordingConsentMessage === 'string' ? existingRaw.recordingConsentMessage : ''),
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, meetingPath, 'leaveMeetingRoom', {
      userStatus: rawUser.status || null,
      userRole: rawUser.role || null,
      inParticipantIds: rawParticipantIds.includes(actorUid),
      inActiveParticipantIds: rawActiveIds.includes(actorUid),
      existingStatus: existingRaw.status || null,
      autoCompleted
    });
  }

  // Optional participant presence & system message cleanup (non-fatal)
  if (!autoCompleted) {
    try {
      const partRef = doc(db, 'meetings', meetingId, 'participants', actorUid);
      const partSnap = await fetchDocFresh(partRef);
      if (partSnap.exists()) {
        await updateDoc(partRef, {
          inRoom: false,
          leftAt: nowIso,
          updatedAt: serverTimestamp()
        });
      }
    } catch (presenceErr) {
      console.warn(`[TaskFlow] Non-fatal: could not update participant presence at ${participantPath}:`, presenceErr);
    }

    try {
      await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
        meetingId,
        senderId: actorUid,
        senderName: exactName,
        senderRole: exactRole,
        kind: 'system',
        text: `${clampString(exactName, 80) || 'Participant'} left the meeting room.`,
        createdAt: serverTimestamp()
      });
    } catch (msgErr) {
      console.warn(`[TaskFlow] Non-fatal: could not post leave-meeting message at ${messagesPath}:`, msgErr);
    }
  }

  return { autoCompleted, alreadyCompleted: false };
}

export async function endMeetingRoom(meetingId, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }

  const nowIso = new Date().toISOString();
  const meetingPath = `meetings/${meetingId}`;
  const messagesPath = `meetings/${meetingId}/messages`;
  const participantsPath = `meetings/${meetingId}/participants`;
  const userPath = `users/${actorUid}`;

  let existingSnap;
  try {
    existingSnap = await fetchDocFresh(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'endMeetingRoom');
  }
  if (!existingSnap.exists()) {
    throw new Error('Meeting not found.');
  }

  const existingRaw = existingSnap.data() || {};
  const existing = mapMeetingDoc(existingSnap);

  if (existing.status === 'Completed' || existingRaw.status === 'Completed') {
    return { alreadyCompleted: true };
  }

  let userSnap;
  try {
    userSnap = await fetchUserDocFresh(actorUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath, 'endMeetingRoom');
  }
  if (!userSnap.exists()) {
    throw new Error(`Your user profile (${userPath}) was not found in Firestore.`);
  }
  const rawUser = userSnap.data() || {};
  if (rawUser.status !== 'Active') {
    throw new Error(
      `Your account status is "${String(rawUser.status || 'missing')}" — Firestore rules require status == "Active".`
    );
  }

  const isServerAdmin = rawUser.role === 'admin';
  const rawParticipantIds = Array.isArray(existingRaw.participantIds) ? existingRaw.participantIds : [];
  const rawActiveIds = Array.isArray(existingRaw.activeParticipantIds) ? existingRaw.activeParticipantIds : [];
  const isCreator = existingRaw.createdBy === actorUid;
  const isActiveInRoom = rawActiveIds.includes(actorUid);

  if (!isServerAdmin && !isCreator && !isActiveInRoom) {
    throw new Error('Only an active Administrator, meeting organizer, or active participant can end this meeting.');
  }

  inspectMeetingDocCompatibility(existingRaw, meetingId);

  const exactRole = isServerAdmin ? 'admin' : 'employee';
  const exactName =
    typeof rawUser.name === 'string' && rawUser.name.length >= 1 && rawUser.name.length <= 100
      ? rawUser.name
      : clampString(session && session.name, 100) || 'Participant';

  // Required meeting completion update MUST run independently from optional messages and presence cleanup
  const updatePayload = {
    status: 'Completed',
    activeParticipantIds: [],
    endedAt: nowIso,
    isRecording: false,
    recordingStartedBy: '',
    recordingStartedByName: '',
    recordingConsentMessage: '',
    updatedAt: serverTimestamp()
  };

  try {
    await updateDoc(doc(db, 'meetings', meetingId), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, meetingPath, 'endMeetingRoom', {
      userStatus: rawUser.status || null,
      userRole: rawUser.role || null,
      isCreator,
      inParticipantIds: rawParticipantIds.includes(actorUid),
      inActiveParticipantIds: isActiveInRoom,
      existingStatus: existingRaw.status || null,
      existingIsRecording: Boolean(existingRaw.isRecording),
      affectedKeys: Object.keys(updatePayload)
    });
  }

  // Optional participant presence cleanup (non-fatal; skipped if rules forbid post-completion presence writes)
  try {
    if (isServerAdmin || isCreator) {
      const partsSnap = await getDocs(collection(db, 'meetings', meetingId, 'participants'));
      const batch = writeBatch(db);
      let hasPresenceUpdates = false;
      partsSnap.docs.forEach((d) => {
        if (d.data().inRoom) {
          hasPresenceUpdates = true;
          batch.update(d.ref, {
            inRoom: false,
            leftAt: nowIso,
            updatedAt: serverTimestamp()
          });
        }
      });
      if (hasPresenceUpdates) {
        await batch.commit();
      }
    } else if (isActiveInRoom) {
      const selfPartRef = doc(db, 'meetings', meetingId, 'participants', actorUid);
      const selfSnap = await fetchDocFresh(selfPartRef);
      if (selfSnap.exists() && selfSnap.data().inRoom) {
        await updateDoc(selfPartRef, {
          inRoom: false,
          leftAt: nowIso,
          updatedAt: serverTimestamp()
        });
      }
    }
  } catch (presenceErr) {
    console.warn(`[TaskFlow] Non-fatal: could not update participant presence at ${participantsPath}:`, presenceErr);
  }

  // Optional end-meeting system message only when caller is an invited participant (non-fatal)
  if (rawParticipantIds.includes(actorUid)) {
    try {
      await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
        meetingId,
        senderId: actorUid,
        senderName: exactName,
        senderRole: exactRole,
        kind: 'system',
        text: `${clampString(exactName, 80) || 'Participant'} ended the meeting.`,
        createdAt: serverTimestamp()
      });
    } catch (msgErr) {
      console.warn(`[TaskFlow] Non-fatal: could not post end-meeting message at ${messagesPath}:`, msgErr);
    }
  }

  return { alreadyCompleted: false };
}

export async function sendMeetingMessage(meetingId, text, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }
  const cleanText = clampString(text, 2000);
  if (!cleanText) {
    throw new Error('Please enter a message before sending.');
  }
  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: actorUid,
      senderName: clampString(session && session.name, 100) || 'Participant',
      senderRole: isAdminRole(session && session.role) ? 'admin' : 'employee',
      kind: 'chat',
      text: cleanText,
      createdAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `meetings/${meetingId}/messages`, 'sendMeetingMessage');
  }
}

export async function startMeetingRecording(meetingId, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    throw new Error('Authentication required. Please sign in again.');
  }

  const meetingPath = `meetings/${meetingId}`;
  const messagesPath = `meetings/${meetingId}/messages`;
  const userPath = `users/${actorUid}`;

  let existingSnap;
  try {
    existingSnap = await fetchDocFresh(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'startMeetingRecording');
  }
  if (!existingSnap.exists()) {
    throw new Error('Meeting not found.');
  }

  const existingRaw = existingSnap.data() || {};
  if (existingRaw.status === 'Completed') {
    throw new Error('Cannot start recording on a completed meeting.');
  }

  const rawParticipantIds = Array.isArray(existingRaw.participantIds) ? existingRaw.participantIds : [];
  const rawActiveIds = Array.isArray(existingRaw.activeParticipantIds) ? existingRaw.activeParticipantIds : [];
  if (!rawParticipantIds.includes(actorUid)) {
    throw new Error('You must be listed as an invited participant (participantIds) to record this meeting.');
  }
  if (!rawActiveIds.includes(actorUid)) {
    throw new Error('You must join the meeting room (activeParticipantIds) before starting recording.');
  }
  if (existingRaw.isRecording === true) {
    return;
  }

  inspectMeetingDocCompatibility(existingRaw, meetingId);

  let userSnap;
  try {
    userSnap = await fetchUserDocFresh(actorUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath, 'startMeetingRecording');
  }
  if (!userSnap.exists()) {
    throw new Error(`Your user profile (${userPath}) was not found in Firestore.`);
  }

  const rawUser = userSnap.data() || {};
  if (rawUser.status !== 'Active') {
    throw new Error(
      `Your account status is "${String(rawUser.status || 'missing')}" — Firestore rules require status == "Active".`
    );
  }
  if (rawUser.role !== 'admin' && rawUser.role !== 'employee') {
    throw new Error(`Your user role "${String(rawUser.role || 'missing')}" is invalid.`);
  }

  // Must match userDoc().name verbatim when present so rule anti-impersonation check passes
  const speakerName =
    typeof rawUser.name === 'string' && rawUser.name.length >= 1 && rawUser.name.length <= 100
      ? rawUser.name
      : clampString(session && session.name, 100) || 'Participant';
  const speakerRole = rawUser.role === 'admin' ? 'admin' : 'employee';
  const consentMessage = `${speakerName} started audio recording & transcription (all participants informed).`.slice(0, 300);

  const updatePayload = {
    isRecording: true,
    recordingStartedBy: actorUid,
    recordingStartedByName: speakerName,
    recordingConsentMessage: consentMessage,
    updatedAt: serverTimestamp()
  };

  try {
    await updateDoc(doc(db, 'meetings', meetingId), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, meetingPath, 'startMeetingRecording', {
      userStatus: rawUser.status || null,
      userRole: rawUser.role || null,
      userHasName: typeof rawUser.name === 'string' && rawUser.name.length > 0,
      inParticipantIds: rawParticipantIds.includes(actorUid),
      inActiveParticipantIds: rawActiveIds.includes(actorUid),
      existingStatus: existingRaw.status || null,
      existingIsRecording: existingRaw.isRecording,
      affectedKeys: Object.keys(updatePayload)
    });
  }

  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: actorUid,
      senderName: speakerName,
      senderRole: speakerRole,
      kind: 'system',
      text: consentMessage,
      createdAt: serverTimestamp()
    });
  } catch (msgErr) {
    console.warn(`[TaskFlow] Non-fatal: could not post recording-start message at ${messagesPath}:`, msgErr);
  }
}

export async function stopMeetingRecording(meetingId, session) {
  const actorUid = (auth.currentUser && auth.currentUser.uid) || (session && session.uid) || '';
  if (!actorUid) {
    return;
  }

  const meetingPath = `meetings/${meetingId}`;
  const messagesPath = `meetings/${meetingId}/messages`;

  let existingSnap;
  try {
    existingSnap = await fetchDocFresh(doc(db, 'meetings', meetingId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, meetingPath, 'stopMeetingRecording');
  }
  if (!existingSnap.exists()) {
    return;
  }

  const existingRaw = existingSnap.data() || {};
  if (existingRaw.status === 'Completed' || existingRaw.isRecording !== true) {
    return;
  }

  let userSnap;
  try {
    userSnap = await fetchUserDocFresh(actorUid);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${actorUid}`, 'stopMeetingRecording');
  }
  if (!userSnap.exists()) {
    return;
  }
  const rawUser = userSnap.data() || {};
  if (rawUser.status !== 'Active') {
    return;
  }

  const rawParticipantIds = Array.isArray(existingRaw.participantIds) ? existingRaw.participantIds : [];
  const rawActiveIds = Array.isArray(existingRaw.activeParticipantIds) ? existingRaw.activeParticipantIds : [];
  const isAuthorizedStopper =
    rawUser.role === 'admin' ||
    existingRaw.createdBy === actorUid ||
    existingRaw.recordingStartedBy === actorUid;

  if (!rawParticipantIds.includes(actorUid) || !rawActiveIds.includes(actorUid) || !isAuthorizedStopper) {
    return;
  }

  inspectMeetingDocCompatibility(existingRaw, meetingId);

  try {
    await updateDoc(doc(db, 'meetings', meetingId), {
      isRecording: false,
      recordingStartedBy: '',
      recordingStartedByName: '',
      recordingConsentMessage: '',
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, meetingPath, 'stopMeetingRecording', {
      userStatus: rawUser.status || null,
      userRole: rawUser.role || null,
      inParticipantIds: rawParticipantIds.includes(actorUid),
      inActiveParticipantIds: rawActiveIds.includes(actorUid),
      existingStatus: existingRaw.status || null,
      existingIsRecording: existingRaw.isRecording
    });
  }

  const speakerName =
    typeof rawUser.name === 'string' && rawUser.name.length >= 1 && rawUser.name.length <= 100
      ? rawUser.name
      : clampString(session && session.name, 100) || 'Participant';
  const speakerRole = rawUser.role === 'admin' ? 'admin' : 'employee';
  try {
    await addDoc(collection(db, 'meetings', meetingId, 'messages'), {
      meetingId,
      senderId: actorUid,
      senderName: speakerName,
      senderRole: speakerRole,
      kind: 'system',
      text: `${speakerName} stopped audio recording.`,
      createdAt: serverTimestamp()
    });
  } catch (msgErr) {
    console.warn(`[TaskFlow] Non-fatal: could not post recording-stop message at ${messagesPath}:`, msgErr);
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
    return { saved: false, sessionOnly: true, emptySpeech: true };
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
      meetingId,
      audioBase64,
      mimeType: audioBlob.type || 'audio/webm',
      durationSec: Math.max(0, Math.min(7200, Math.round(Number(durationSec) || 0)))
    })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || 'Speech-to-text transcription failed.');
  }

  const text = clampString(data.text, 10000);
  if (data.emptySpeech || !text) {
    return { saved: false, sessionOnly: true, emptySpeech: true };
  }

  const segment = {
    id: `seg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    meetingId,
    speakerId: (session && session.uid) || '',
    speakerName: clampString(session && session.name, 100) || 'Participant',
    text,
    recordedAt: data.recordedAt || new Date().toISOString(),
    durationSec: Number(data.durationSec || durationSec || 0),
    source: data.source || 'gemini-3.5-transcribe',
    sessionOnly: true
  };

  return {
    saved: true,
    sessionOnly: true,
    emptySpeech: false,
    id: segment.id,
    segment,
    text
  };
}

export async function generateAndSaveMeetingMom(meetingOrId, session, sessionTranscripts = []) {
  let meeting = null;
  if (meetingOrId && typeof meetingOrId === 'object') {
    meeting = meetingOrId;
  } else {
    const meetingId = clampString(meetingOrId, 128);
    try {
      const mSnap = await getDoc(doc(db, 'meetings', meetingId));
      if (!mSnap.exists()) throw new Error('Meeting not found.');
      meeting = mapMeetingDoc(mSnap);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `meetings/${meetingId}`, 'generateAndSaveMeetingMom');
    }
  }

  const validSegments = (Array.isArray(sessionTranscripts) ? sessionTranscripts : [])
    .map((seg) => ({
      speakerName: clampString(seg && seg.speakerName, 100) || clampString(session && session.name, 100) || 'Participant',
      text: clampString(seg && seg.text, 10000),
      recordedAt: clampString(seg && seg.recordedAt, 40)
    }))
    .filter((seg) => seg.text.length > 0);

  if (validSegments.length === 0) {
    return {
      ok: false,
      reason: 'unavailable',
      message:
        'Minutes of Meeting (MoM) cannot be generated because no spoken transcript was captured in this browser session.'
    };
  }

  const idToken = await getIdToken();
  const resp = await fetch('/api/meetings/generate-mom', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({
      meetingId: meeting.id,
      title: meeting.title || 'Untitled Meeting',
      agenda: meeting.agenda || '',
      meetingDate: meeting.meetingDate || '',
      startTime: meeting.startTime || '',
      meetingType: meeting.meetingType === 'In-person' ? 'In-person' : 'Online',
      participants: Array.isArray(meeting.participantNames) ? meeting.participantNames : [],
      transcriptSegments: validSegments
    })
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || 'Could not generate Minutes of Meeting.');
  }

  if (data.reason === 'unavailable') {
    return {
      ok: false,
      reason: 'unavailable',
      message:
        data.message ||
        'Minutes of Meeting (MoM) cannot be generated because no spoken transcript was captured in this browser session.'
    };
  }

  return {
    ok: true,
    sessionOnly: true,
    mom: data.mom || null
  };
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
    handleFirestoreError(err, OperationType.DELETE, `meetings/${meetingId}`, 'deleteMeeting');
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
