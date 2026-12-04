// "Another device" on a sync server: node probes/otherDevice.mjs <ws-uri> find|edit <automerge-url> [key=value]
import { makePeer, shutdown } from '../test/helpers.js';
import { createSyncServers } from '../syncServers.js';

const [uri, command, url, assignment] = process.argv.slice(2);
const peer = makePeer();
const servers = createSyncServers(peer.backend);
await servers.add(uri);
const handle = await peer.repo.find(url);
if (command === 'edit') {
	const [key, value] = assignment.split('=');
	await handle.change((d) => (d[key] = value));
	await new Promise((resolve) => setTimeout(resolve, 1000)); // let it reach the server
}
console.log(JSON.stringify({ command, doc: handle.doc() }));
await servers.removeAll();
await shutdown(peer);
process.exit(0);
