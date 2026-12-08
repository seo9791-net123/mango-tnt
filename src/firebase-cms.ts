import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const PRIMARY_ADMIN_EMAIL = 'seo9791@gmail.com';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

export interface AdminAuthState {
  ready: boolean;
  isSignedIn: boolean;
  isAdmin: boolean;
  uid: string | null;
  email: string | null;
  displayName: string | null;
}

export interface SiteConfigPayload {
  html_data: Record<string, string>;
  download_url: string;
  download_mode: 'default' | 'url' | 'file';
  download_filename: string;
  download_filesize: number;
  guide_url: string;
  guide_type: 'default' | 'pdf' | 'image';
  guide_filename: string;
  guide_filesize: number;
  notice_popup: {
    enabled: boolean;
    title: string;
    summary: string;
    buttonText: string;
    targetUrl: string;
  };
  image_slots: Record<string, { status: string; url: string; fileName: string }>;
  notices: Record<string, unknown>[];
  events: Record<string, unknown>[];
}

export interface VisitorStatsResult {
  daily: number;
  total: number;
}

let currentAuthState: AdminAuthState = {
  ready: false,
  isSignedIn: false,
  isAdmin: false,
  uid: null,
  email: null,
  displayName: null,
};

const authListeners = new Set<(state: AdminAuthState) => void>();

async function verifyAdminRole(user: User | null): Promise<boolean> {
  if (!user) return false;
  if (
    user.email &&
    user.email.toLowerCase() === PRIMARY_ADMIN_EMAIL &&
    user.emailVerified
  ) {
    return true;
  }
  const adminDocPath = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, adminDocPath);
  }
}

onAuthStateChanged(auth, async (user) => {
  let isAdmin = false;
  if (user) {
    try {
      isAdmin = await verifyAdminRole(user);
    } catch {
      isAdmin = false;
    }
  }
  currentAuthState = {
    ready: true,
    isSignedIn: Boolean(user),
    isAdmin,
    uid: user?.uid ?? null,
    email: user?.email ?? null,
    displayName: user?.displayName ?? null,
  };
  authListeners.forEach((cb) => {
    try {
      cb(currentAuthState);
    } catch (err) {
      console.error('Auth listener error:', err);
    }
  });
});

async function incrementTotalCounter(): Promise<void> {
  const path = 'visitor_stats/total';
  const ref = doc(db, 'visitor_stats', 'total');
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        tx.set(ref, {
          count: 1,
          updatedAt: serverTimestamp(),
        });
      } else {
        const current = Number(snap.data()?.count) || 0;
        tx.update(ref, {
          count: current + 1,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function incrementDailyCounter(dateKey: string): Promise<void> {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
    throw new Error(`Invalid visitor dateKey: ${dateKey}`);
  }
  const path = `visitor_daily/${dateKey}`;
  const ref = doc(db, 'visitor_daily', dateKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        tx.set(ref, {
          dateKey,
          count: 1,
          updatedAt: serverTimestamp(),
        });
      } else {
        const current = Number(snap.data()?.count) || 0;
        tx.update(ref, {
          count: current + 1,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export const diaFirebaseBridge = {
  getAuthState(): AdminAuthState {
    return currentAuthState;
  },

  onAdminAuthChange(cb: (state: AdminAuthState) => void): () => void {
    authListeners.add(cb);
    if (currentAuthState.ready) {
      cb(currentAuthState);
    }
    return () => {
      authListeners.delete(cb);
    };
  },

  async signInWithGoogle(): Promise<AdminAuthState> {
    const credential = await signInWithPopup(auth, googleProvider);
    const isAdmin = await verifyAdminRole(credential.user);
    currentAuthState = {
      ready: true,
      isSignedIn: true,
      isAdmin,
      uid: credential.user.uid,
      email: credential.user.email,
      displayName: credential.user.displayName,
    };
    return currentAuthState;
  },

  async signOutGoogle(): Promise<void> {
    await signOut(auth);
  },

  subscribeSiteConfig(
    onData: (config: Record<string, unknown> | null, fromCache: boolean) => void,
    onError?: (err: unknown) => void
  ): Unsubscribe {
    const path = 'site_config/main';
    const ref = doc(db, 'site_config', 'main');
    return onSnapshot(
      ref,
      (snapshot) => {
        if (snapshot.exists()) {
          onData(snapshot.data(), snapshot.metadata.fromCache);
        } else {
          onData(null, snapshot.metadata.fromCache);
        }
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, path);
        } catch (wrappedErr) {
          if (onError) onError(wrappedErr);
        }
      }
    );
  },

  async saveSiteConfig(payload: SiteConfigPayload): Promise<void> {
    const user = auth.currentUser;
    if (!user) {
      throw new Error('FIREBASE_AUTH_REQUIRED');
    }
    const path = 'site_config/main';
    const downloadMode =
      payload.download_mode === 'file' || payload.download_mode === 'url'
        ? payload.download_mode
        : 'default';
    const guideType =
      payload.guide_type === 'pdf' || payload.guide_type === 'image'
        ? payload.guide_type
        : 'default';

    const docData = {
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
      html_data: payload.html_data && typeof payload.html_data === 'object' ? payload.html_data : {},
      download_url: String(payload.download_url || ''),
      download_mode: downloadMode,
      download_filename: String(payload.download_filename || ''),
      download_filesize: Number(payload.download_filesize) || 0,
      guide_url: String(payload.guide_url || ''),
      guide_type: guideType,
      guide_filename: String(payload.guide_filename || ''),
      guide_filesize: Number(payload.guide_filesize) || 0,
      notice_popup: {
        enabled: payload.notice_popup?.enabled !== false,
        title: String(payload.notice_popup?.title ?? ''),
        summary: String(payload.notice_popup?.summary ?? ''),
        buttonText: String(payload.notice_popup?.buttonText ?? ''),
        targetUrl: String(payload.notice_popup?.targetUrl ?? ''),
      },
      image_slots: payload.image_slots && typeof payload.image_slots === 'object' ? payload.image_slots : {},
      notices: Array.isArray(payload.notices) ? payload.notices : [],
      events: Array.isArray(payload.events) ? payload.events : [],
    };

    try {
      await setDoc(doc(db, 'site_config', 'main'), docData);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async recordVisitorVisit(dateKey: string, logData?: { ip?: string; country?: string; city?: string; device?: string; referrer?: string }): Promise<void> {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return;
    if (typeof navigator !== 'undefined') {
      if (navigator.webdriver === true) return;
      const ua = String(navigator.userAgent || '').trim();
      if (
        !ua ||
        /bot|crawler|spider|HeadlessChrome|Vercel|Puppeteer|Playwright|Selenium|PhantomJS|Lighthouse|PageSpeed|Yeti|UptimeRobot|Pingdom/i.test(
          ua
        )
      ) {
        return;
      }
    }
    const sessionKey = `dia_fs_visit_recorded_${dateKey}`;
    let isNewSession = false;
    try {
      if (window.sessionStorage.getItem(sessionKey) !== '1') {
        isNewSession = true;
      }
    } catch {
      isNewSession = true;
    }

    if (isNewSession) {
      await Promise.all([incrementTotalCounter(), incrementDailyCounter(dateKey)]);
      try {
        window.sessionStorage.setItem(sessionKey, '1');
      } catch {
        // ignore
      }
    }

    const logSessionKey = `dia_fs_visit_log_recorded_${dateKey}`;
    let isNewLogSession = false;
    try {
      if (window.sessionStorage.getItem(logSessionKey) !== '1') {
        isNewLogSession = true;
      }
    } catch {
      isNewLogSession = true;
    }

    if (isNewLogSession) {
      try {
        const formatVietnamTime24 = (epochMs: number): string => {
          try {
            return new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Asia/Ho_Chi_Minh',
              hour12: false,
              hourCycle: 'h23',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }).format(new Date(epochMs));
          } catch {
            const vn = new Date(epochMs + 7 * 60 * 60 * 1000);
            const hh = String(vn.getUTCHours()).padStart(2, '0');
            const mm = String(vn.getUTCMinutes()).padStart(2, '0');
            const ss = String(vn.getUTCSeconds()).padStart(2, '0');
            return `${hh}:${mm}:${ss}`;
          }
        };

        const getEntryEpochMs = (entry: Record<string, unknown>): number => {
          if (typeof entry?.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
            return entry.timestamp;
          }
          if (typeof entry?.isoTime === 'string') {
            const parsed = Date.parse(entry.isoTime);
            if (Number.isFinite(parsed)) return parsed;
          }
          return 0;
        };

        const logsRef = doc(db, 'visitor_logs_daily', dateKey);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(logsRef);
          const existingLogs = snap.exists() && Array.isArray(snap.data()?.logs) ? snap.data().logs : [];
          const nowMs = Date.now();
          const newEntry = {
            timestamp: nowMs,
            vietnamTime: formatVietnamTime24(nowMs),
            isoTime: new Date(nowMs).toISOString(),
            ip: String(logData?.ip || '확인 불가').slice(0, 128),
            country: String(logData?.country || '지역 미확인').slice(0, 128),
            city: String(logData?.city || '').slice(0, 128),
            device: String(logData?.device || 'PC (Windows)').slice(0, 128),
            referrer: String(logData?.referrer || '직접 접속').slice(0, 256),
          };
          const updatedLogs = [newEntry, ...existingLogs]
            .sort((a, b) => getEntryEpochMs(b) - getEntryEpochMs(a))
            .slice(0, 500);
          tx.set(logsRef, {
            dateKey,
            logs: updatedLogs,
            updatedAt: serverTimestamp(),
          });
        });
        try {
          window.sessionStorage.setItem(logSessionKey, '1');
        } catch {
          // ignore
        }
      } catch (err) {
        console.warn('Visitor log recording skipped:', err);
      }
    }
  },

  subscribeVisitorStats(
    dateKey: string,
    onStats: (stats: VisitorStatsResult) => void,
    onError?: (err: unknown) => void
  ): () => void {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
      return () => {};
    }

    const latest: VisitorStatsResult = { daily: 0, total: 0 };

    const unsubTotal = onSnapshot(
      doc(db, 'visitor_stats', 'total'),
      (snap) => {
        latest.total = snap.exists() ? Number(snap.data().count) || 0 : 0;
        onStats({ ...latest });
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, 'visitor_stats/total');
        } catch (wrappedErr) {
          if (onError) onError(wrappedErr);
        }
      }
    );

    const unsubDaily = onSnapshot(
      doc(db, 'visitor_daily', dateKey),
      (snap) => {
        latest.daily = snap.exists() ? Number(snap.data().count) || 0 : 0;
        onStats({ ...latest });
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, `visitor_daily/${dateKey}`);
        } catch (wrappedErr) {
          if (onError) onError(wrappedErr);
        }
      }
    );

    return () => {
      unsubTotal();
      unsubDaily();
    };
  },

  subscribeVisitorLogs(
    dateKey: string,
    onLogs: (logs: any[]) => void
  ): () => void {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
      return () => {};
    }
    const ref = doc(db, 'visitor_logs_daily', dateKey);
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data()?.logs)) {
          onLogs(snap.data().logs);
        } else {
          onLogs([]);
        }
      },
      (err) => {
        console.warn('Visitor logs subscription error:', err);
        onLogs([]);
      }
    );
  },

  async refreshVisitorStats(dateKey: string): Promise<VisitorStatsResult> {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
      return { daily: 0, total: 0 };
    }

    let daily = 0;
    let total = 0;

    try {
      const totalSnap = await getDoc(doc(db, 'visitor_stats', 'total'));
      total = totalSnap.exists() ? Number(totalSnap.data().count) || 0 : 0;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, 'visitor_stats/total');
    }

    try {
      const dailySnap = await getDoc(doc(db, 'visitor_daily', dateKey));
      daily = dailySnap.exists() ? Number(dailySnap.data().count) || 0 : 0;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `visitor_daily/${dateKey}`);
    }

    return { daily, total };
  },

  async refreshVisitorLogs(dateKey: string): Promise<Record<string, unknown>[]> {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
      return [];
    }
    const path = `visitor_logs_daily/${dateKey}`;
    try {
      const snap = await getDoc(doc(db, 'visitor_logs_daily', dateKey));
      if (snap.exists() && Array.isArray(snap.data()?.logs)) {
        return snap.data().logs;
      }
      return [];
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  },

  async clearVisitorLogs(dateKey: string): Promise<void> {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
      return;
    }
    const path = `visitor_logs_daily/${dateKey}`;
    try {
      await setDoc(doc(db, 'visitor_logs_daily', dateKey), {
        dateKey,
        logs: [],
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },
};

declare global {
  interface Window {
    diaFirebaseBridge?: typeof diaFirebaseBridge;
  }
}

window.diaFirebaseBridge = diaFirebaseBridge;
window.dispatchEvent(new CustomEvent('dia:firebase-ready', { detail: diaFirebaseBridge }));
