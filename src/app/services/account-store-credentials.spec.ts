import { PreferencesWeb } from '@capacitor/preferences/dist/esm/web';
import { SecureStoragePluginWeb } from 'capacitor-secure-storage-plugin/dist/esm/web';
import { AccountStoreService } from './account-store.service';

describe('Account secure credential reads', () => {
  it('keeps offline card data and purges credentials, contact and linked profiles from legacy caches', async () => {
    const expected = { id: 1, unique_ils_id: 2, ils_barcode: 'synthetic-card', numCheckedOut: 3 };
    const legacy = { ...expected, sessionId: 'private', token: 'private', email: 'example@example.org',
      linkedUsers: [{id: 5}], password: 'private' };
    spyOn(PreferencesWeb.prototype, 'get').and.resolveTo({ value: JSON.stringify(legacy) });
    const set = spyOn(PreferencesWeb.prototype, 'set').and.resolveTo();
    const store = new AccountStoreService();
    expect(await store.getCachedProfile('synthetic-account')).toEqual(expected);
    expect(JSON.parse(set.calls.mostRecent().args[0].value)).toEqual(expected);
  });

  it('does not delete a retained credential when a restored index repeats an ID', async () => {
    const account = { id: 'synthetic-a', username: 'synthetic-reader', label: 'Reader' };
    spyOn(PreferencesWeb.prototype, 'get').and.resolveTo({ value: JSON.stringify([account, account]) });
    spyOn(PreferencesWeb.prototype, 'set').and.resolveTo();
    const store = new AccountStoreService();
    const remove = spyOn(store, 'deletePassword').and.resolveTo();
    expect((await store.listAccounts()).map(row => row.id)).toEqual([account.id]);
    expect(remove).not.toHaveBeenCalled();
  });

  it('retries a transient storage failure and shares only successful reads', async () => {
    let attempts = 0;
    const get = spyOn(SecureStoragePluginWeb.prototype, 'get').and.callFake(async () => {
      if (++attempts === 1) throw new Error('storage unavailable');
      return { value: 'synthetic-password' };
    });
    const store = new AccountStoreService();
    expect(await store.getPassword('synthetic-account')).toBeNull();
    expect(await store.getPassword('synthetic-account')).toBe('synthetic-password');
    expect(await store.getPassword('synthetic-account')).toBe('synthetic-password');
    expect(get).toHaveBeenCalledTimes(2);
  });
});
