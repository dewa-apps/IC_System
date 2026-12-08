/// <reference types="vite/client" />
import { initializeApp } from 'firebase/app';
import { getAuth, type Auth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { initializeFirestore, type Firestore, persistentLocalCache, persistentMultipleTabManager, getDocFromServer, doc } from 'firebase/firestore';

declare const __FIREBASE_CONFIG__: Record<string, any> | undefined;

const config: Record<string, any> =
  typeof __FIREBASE_CONFIG__ !== 'undefined' && __FIREBASE_CONFIG__ ? __FIREBASE_CONFIG__ : {};

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || config.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || config.authDomain,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || config.projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || config.storageBucket,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || config.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || config.appId,
  firestoreDatabaseId: import.meta.env.VITE_FIREBASE_DATABASE_ID || config.firestoreDatabaseId || '(default)'
};

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;

if (isFirebaseConfigured) {
  // Initialize Firebase SDK
  const app = initializeApp(firebaseConfig);

  // Initialize Firestore with persistent caching to reduce read operations
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  }, firebaseConfig.firestoreDatabaseId);

  authInstance = getAuth(app);
} else {
  console.warn('Firebase configuration is missing (firebase-applet-config.json not found or empty).');
}

export const db = dbInstance as unknown as Firestore;
export const auth = authInstance as unknown as Auth;
export const googleProvider = new GoogleAuthProvider();

export const signInWithGoogle = async () => {
  if (!isFirebaseConfigured || !authInstance) {
    throw new Error('Firebase configuration is missing. Restore firebase-applet-config.json or re-run Firebase setup.');
  }
  await signInWithPopup(authInstance, googleProvider);
};

export const logOut = async () => {
  if (!authInstance) return;
  try {
    await signOut(authInstance);
  } catch (error) {
    console.error("Error signing out", error);
  }
};

// Test connection
async function testConnection() {
  if (!dbInstance) return;
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration. ");
    }
  }
}
testConnection();
