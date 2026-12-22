const { Client, Databases, Query, ID, Permission, Role } = require('node-appwrite');

module.exports = async ({ req, res, log, error }) => {
  try {
    const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT;
    const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID;
    const apiKey = process.env.XREDRO_ADMIN_API_KEY;
    const databaseId = process.env.XREDRO_DATABASE_ID || '695c4fce0039f513dc83';
    const usersCollectionId = process.env.XREDRO_USERS_COLLECTION_ID || '695c501b001d24549b03';
    const subscriptionsCollectionId = process.env.XREDRO_SUBSCRIPTIONS_COLLECTION_ID || 'subscriptions';

    const missingVariables = [];
    if (!endpoint) missingVariables.push('APPWRITE_FUNCTION_API_ENDPOINT');
    if (!projectId) missingVariables.push('APPWRITE_FUNCTION_PROJECT_ID');
    if (!apiKey) missingVariables.push('XREDRO_ADMIN_API_KEY');
    if (missingVariables.length) {
      error(`Missing required environment variables: ${missingVariables.join(', ')}`);
      return res.json({
        ok: false,
        message: `Required environment variables are missing: ${missingVariables.join(', ')}.`,
        diagnostic: {
          stage: 'Function environment configuration',
          missingVariables,
          likelyCause: 'One or more required variables are not available to this deployed Function. Add the missing variables in the Function Settings → Environment variables, then create a new deployment. Appwrite normally provides APPWRITE_FUNCTION_API_ENDPOINT and APPWRITE_FUNCTION_PROJECT_ID automatically; XREDRO_ADMIN_API_KEY must be added manually.',
          fix: 'Do not share the API key value. Confirm only the variable names and redeploy the Function.'
        }
      }, 500);
    }

    const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
    const databases = new Databases(client);
    const body = req.bodyJson || {};
    const action = String(body.action || '');

    if (action === 'findUser') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.json({ ok: false, message: 'Enter a valid customer email.' }, 400);
      }
      const result = await databases.listDocuments(databaseId, usersCollectionId, [
        Query.equal('email', email), Query.limit(1)
      ]);
      if (!result.documents.length) return res.json({ ok: false, message: 'No X-Redro account was found with that email.' }, 404);
      const profile = result.documents[0];
      if (!profile.userId) return res.json({ ok: false, message: 'This account record has no user ID.' }, 422);
      // Also report any plan that is still running, so the admin page can say "extend" instead of "activate".
      let subscription = null;
      try {
        const subs = await databases.listDocuments(databaseId, subscriptionsCollectionId, [
          Query.equal('userId', profile.userId), Query.equal('status', 'active'), Query.orderDesc('expiresAt'), Query.limit(1)
        ]);
        const running = subs.documents[0];
        if (running && new Date(running.expiresAt) > new Date()) subscription = { plan: running.plan, expiresAt: running.expiresAt };
      } catch (_) { /* the lookup still works without it */ }
      return res.json({ ok: true, user: { userId: profile.userId, email: profile.email, username: profile.username || '' }, subscription });
    }

    if (action === 'activate') {
      const userId = String(body.userId || '').trim();
      const planName = String(body.plan || '');
      const durationDays = Number(body.days);
      const presets = { weekly: 7, monthly: 30, bimonthly: 60, quarterly: 90, fourmonthly: 120 };
      const expectedDays = presets[planName];
      const validCustom = planName.startsWith('custom-') && Number.isInteger(durationDays) && durationDays >= 1 && durationDays <= 3650;
      if (!userId || !(expectedDays === durationDays || validCustom)) {
        return res.json({ ok: false, message: 'Invalid account or subscription duration.' }, 400);
      }

      let profile;
      try { profile = await databases.getDocument(databaseId, usersCollectionId, userId); }
      catch (_) {
        const result = await databases.listDocuments(databaseId, usersCollectionId, [Query.equal('userId', userId), Query.limit(1)]);
        profile = result.documents[0];
      }
      if (!profile || profile.userId !== userId) return res.json({ ok: false, message: 'The selected customer account could not be confirmed.' }, 404);

      const now = new Date();
      // Time the customer still has is kept: the new plan starts counting from the end of the running one.
      // The plan name and durationDay stay exactly as requested (the plan "as is"); only expiresAt includes the remaining time.
      let base = new Date(now);
      let previousExpiresAt = null;
      const running = await databases.listDocuments(databaseId, subscriptionsCollectionId, [
        Query.equal('userId', userId), Query.equal('status', 'active'), Query.orderDesc('expiresAt'), Query.limit(1)
      ]);
      if (running.documents[0] && new Date(running.documents[0].expiresAt) > now) {
        base = new Date(running.documents[0].expiresAt);
        previousExpiresAt = base.toISOString();
      }
      const expiry = new Date(base);
      expiry.setDate(expiry.getDate() + durationDays);
      const planLabel = presets[planName] ? planName : `custom-${durationDays}-days`;

      // Create first so a failed create never disables the customer's current plan.
      const created = await databases.createDocument(databaseId, subscriptionsCollectionId, ID.unique(), {
        userId, plan: planLabel, durationDay: durationDays,
        startsAt: now.toISOString(), expiresAt: expiry.toISOString(), status: 'active'
      }, [Permission.read(Role.user(userId))]);

      const existing = await databases.listDocuments(databaseId, subscriptionsCollectionId, [
        Query.equal('userId', userId), Query.equal('status', 'active'), Query.limit(100)
      ]);
      let retireFailures = 0;
      for (const sub of existing.documents) {
        if (sub.$id === created.$id) continue;
        try { await databases.updateDocument(databaseId, subscriptionsCollectionId, sub.$id, { status: 'expired' }); }
        catch (err) { retireFailures++; error(`Could not retire previous subscription ${sub.$id}: ${err.message}`); }
      }
      return res.json({
        ok: true,
        user: { email: profile.email, username: profile.username || '' },
        subscription: { id: created.$id, plan: planLabel, days: durationDays, expiresAt: expiry.toISOString() },
        extended: !!previousExpiresAt, previousExpiresAt, remainingMs: previousExpiresAt ? Math.max(0, base.getTime() - now.getTime()) : 0,
        warning: retireFailures ? 'The new subscription is active, but one or more older active records could not be retired. Check the Subscriptions collection.' : ''
      });
    }

    return res.json({ ok: false, message: 'Unknown admin action.' }, 400);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    const type = err && err.type ? err.type : (err && err.name ? err.name : 'Error');
    const code = err && err.code !== undefined ? err.code : null;
    error(err && err.stack ? err.stack : String(err));
    return res.json({
      ok: false,
      message: `The Function failed during a database or server operation: ${message}`,
      diagnostic: {
        stage: 'Function server/database operation',
        errorType: type,
        errorCode: code,
        message,
        likelyCause: 'Check the API key scopes, database and collection IDs, collection permissions, document attributes, and the Function execution log for this request.',
        executionLog: 'Appwrite Console → Functions → subscription-admin → Executions → select the matching execution.'
      }
    }, 500);
  }
};
