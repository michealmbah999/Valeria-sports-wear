const invalidTokenCodes = new Set([
  'auth/argument-error', 'auth/invalid-argument', 'auth/invalid-id-token',
  'auth/id-token-expired', 'auth/id-token-revoked'
]);

export function createCustomerVerifier(projectId) {
  let adminAuth;
  return async token => {
    adminAuth ??= Promise.all([import('firebase-admin/app'), import('firebase-admin/auth')])
      .then(([app, auth]) => auth.getAuth(app.getApps().find(instance => instance.name === 'valeria-assistant')
        ?? app.initializeApp({ projectId }, 'valeria-assistant')));
    const auth = await adminAuth;
    try {
      const identity = await auth.verifyIdToken(token);
      return identity.firebase?.sign_in_provider === 'google.com' && identity.uid ? identity.uid : null;
    } catch (error) {
      if (invalidTokenCodes.has(error.code)) return null;
      throw error;
    }
  };
}
