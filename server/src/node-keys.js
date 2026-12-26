// Makes the settings a new node needs. Keep them secret, and back them up:
// losing BALLOT_SECRET means members can no longer change votes on open polls.
import { createNodeKeys } from '../../core/ledger.js';
import { newToken } from './config.js';

const keys = await createNodeKeys();
console.log(`CODE_SECRET=${newToken()}\nBALLOT_SECRET=${newToken()}\nNODE_PRIVATE_KEY=${keys.privateKey}\nNODE_PUBLIC_KEY=${keys.publicKey}`);
