/* Appwrite settings for the whole site. */
window.XR_CFG = {
  endpoint: "https://nyc.cloud.appwrite.io/v1",
  projectId: "xredro",
  telegramUrl: "https://telegram-alerts2.nyc.appwrite.run"   // add later, e.g. https://xxxx.nyc.appwrite.run
};

/* Store (form) IDs are short random codes, so stores are looked up by their owner. */
window.xrMyForm = async function (databases, userId) {
  const r = await databases.listDocuments("695c4fce0039f513dc83", "form", [Appwrite.Query.equal("userId", userId), Appwrite.Query.limit(1)]);
  return r.documents[0] || null;
};
window.xrCreateForm = async function (databases, userId, data) {
  const abc = "23456789abcdefghjkmnpqrstuvwxyz";
  for (let i = 0; i < 5; i++) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => abc[n % abc.length]).join("");
    try {
      return await databases.createDocument("695c4fce0039f513dc83", "form", id, Object.assign({ userId }, data));
    } catch (err) {
      if (!err || err.code !== 409) throw err;
      const mine = await window.xrMyForm(databases, userId); // another tab got there first
      if (mine) return mine;
    }
  }
  throw new Error("Could not create your store. Please reload.");
};
