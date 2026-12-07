import "./qrcode.js";
import {Html5QrcodeScanner} from "html5-qrcode";
import {coreRepo} from "../webstrates/coreRepo.js";
import {webrtcTransport} from "./webrtcTransport.js";

await import("es-module-shims")

let connection;
const P2P_SERVICE = "mywebstrates-p2p";

let repo = await coreRepo.createRepo({ role: "p2p" });
// relay: lookups from this device's tabs reach the other device through this page.
await coreRepo.connectToServiceWorker(repo, { relay: true });

// Two data channels, one opened (in Subduction's sense) from each side: a node only forwards
// lookups over connections it opened itself, and strates must be found in both directions.
const OFFERER_OPENS = "offerer-opens";
const ANSWERER_OPENS = "answerer-opens";
const connections = [];

function connectChannel(channel, accept) {
	const transport = new webrtcTransport.WebRTCTransport(channel);
	const connecting = coreRepo.connectTransport(repo, transport, { accept, serviceName: P2P_SERVICE });
	connections.push(connecting);
	connecting.then(
		(peerId) => console.log("Connected to peer", peerId, accept ? "(accepted)" : "(opened)"),
		(error) => {
			console.error("Peer connection failed", error);
			document.getElementById("output").innerText = "Error: " + error;
		}
	);
	if (connections.length === 2) {
		Promise.all(connections).then(([peerId]) => window.__p2pConnected?.(peerId), () => {});
	}
}

function watchChannel(channel, accept) {
	channel.onopen = ()=>{
		document.getElementById("output").innerText = "Connection established";
		connectChannel(channel, accept);
	};
	channel.onclose = ()=>{
		console.log("Connection closed")
		document.getElementById("output").innerText = "Channel closed";
	};
	channel.onerror = (e)=>{
		console.log("Error",e);
		document.getElementById("output").innerText = "Error: "+e;
	};
}
window.repo = repo;

// The connection steps without QR codes, e.g. for tests: createChallenge() on one device gives an
// offer, createResponse(offer) on the other an answer, processResponse(answer) completes it.
window.p2p = {
	createChallenge: async () => ({ type: "offer", sdp: (await createChallenge()).sdp }),
	createResponse: async (offer) => ({ type: "answer", sdp: (await createResponse(offer)).sdp }),
	processResponse: (answer) => processResponse(answer),
	connected: new Promise((resolve) => (window.__p2pConnected = resolve)),
};

function createChallenge(){
	connection = new RTCPeerConnection({
		iceServers: [],
		iceTransportPolicy: "all",
	});
	watchChannel(connection.createDataChannel(OFFERER_OPENS), false);
	watchChannel(connection.createDataChannel(ANSWERER_OPENS), true);

	// Arbitrary limitation: Generate an offer 1s after the first candidate resolves
	// TODO: Timeout otherwise
	let waitingForFirstCandidate = true;
	return new Promise((resolve, reject)=>{
		connection.onicecandidate = (e) => {
			if (waitingForFirstCandidate){
				waitingForFirstCandidate = false;
				setTimeout(async ()=>{
					resolve(await connection.createOffer());
				},1000);
			}
		}
		connection.onicegatheringstatechange = (e)=>{
			console.log("State change",e);
		}
		connection.onicecandidateerror = ()=>{
			console.log("Candidate error");
		}

		// Create initial offer without ICE trickled candidates
		let offer = connection.createOffer();
		offer.then(()=>{
			connection.setLocalDescription(offer)
		});
	})
}

function createResponse(sdp){
	connection = new RTCPeerConnection();
	connection.ondatachannel = (event) => {
		watchChannel(event.channel, event.channel.label === OFFERER_OPENS);
	};

	// Arbitrary limitation: Generate an answer 1s after the first candidate resolves
	// TODO: Timeout otherwise
	let waitingForFirstCandidate = true;
	return new Promise((resolve, reject)=>{
		connection.onicecandidate = (e) => {
			if (waitingForFirstCandidate){
				waitingForFirstCandidate = false;
				setTimeout(async ()=>{
					resolve(connection.localDescription);
				},1000);
			}
		}
		connection.onicegatheringstatechange = (e)=>{
			console.log("State change",e);
		}
		connection.onicecandidateerror = ()=>{
			console.log("Candidate error");
		}

		// Create initial answer without ICE trickled candidates
		connection.setRemoteDescription(new RTCSessionDescription(sdp)).then(()=>{
			let answer = connection.createAnswer();
			answer.then(()=>{
				connection.setLocalDescription(answer);
			});
		})
	})
}

function processResponse(sdp){
	// Attempt to establish the actual connection using the candidates in the response answer
	connection.setRemoteDescription(new RTCSessionDescription(sdp)).then(()=>{
		console.log("Connecting...");
	})
}


// Codes copied to the clipboard are base64, so they survive being pasted into prompt(), whose
// one-line field drops the line breaks of an SDP. Raw SDP text is still accepted.
const encodeCode = (sdp) => btoa(sdp);
function decodeCode(text) {
	const trimmed = (text || "").trim();
	if (/^v=0/.test(trimmed)) return trimmed + "\n";
	try {
		return atob(trimmed.replace(/\s/g, ""));
	} catch (error) {
		return trimmed + "\n";
	}
}

// embedded: await WPMv2.require([{package: "qrcodejs", repository: "wpm_js_libs"}]);
document.getElementById("challenge").addEventListener("click",async ()=>{
	let target = document.getElementById("qr-challenge");
	let code = await createChallenge();
	await navigator.clipboard.writeText(encodeCode(code.sdp)).catch(() => {});
	new QRCode(target, {
		text: code.sdp,
		width: 2600,
		height: 2600,
		colorDark: "#005500",
		colorLight: "#ffffff",
		correctLevel: QRCode.CorrectLevel.L
	});
	target.onclick = ()=>{
		target.innerHTML = "";
		target.onclick = undefined;
	}
})

// ------------------- Sender
document.getElementById("response-input").addEventListener("click", async ()=>{
	let e = prompt("Paste the response code");
	processResponse({type:"answer", sdp:decodeCode(e)});
});
document.getElementById("response").addEventListener("click", async ()=>{
	async function onScanSuccess(decodedText, decodedResult) {
		html5QrcodeScanner.clear();

		processResponse({type:"answer",sdp:decodedText});
	}

	function onScanFailure(error) {
		// handle scan failure, usually better to ignore and keep scanning.
		// for example:
		console.warn(`Code scan error = ${error}`);
	}

	let html5QrcodeScanner = new Html5QrcodeScanner(
		"scan-response",
		{ fps: 10, qrbox: {width: 600, height: 600} },
		/* verbose= */ false);
	html5QrcodeScanner.render(onScanSuccess, onScanFailure);
})


// Receiver
document.getElementById("receiver").addEventListener("click", async ()=>{
	async function onScanSuccess(decodedText, decodedResult) {
		html5QrcodeScanner.clear();

		let target = document.getElementById("qr-response");
		let code = await createResponse({type:"offer",sdp:decodedText});
		await navigator.clipboard.writeText(encodeCode(code.sdp)).catch(() => {});
		document.getElementById("output").innerText = code.sdp;
		new QRCode(target, {
			text: code.sdp,
			width: 2600,
			height: 2600,
			colorDark: "#000055",
			colorLight: "#ffffff",
			correctLevel: QRCode.CorrectLevel.L
		});
		target.onclick = ()=>{
			target.innerHTML = "";
			target.onclick = undefined;
		}
	}

	function onScanFailure(error) {
		// handle scan failure, usually better to ignore and keep scanning.
		// for example:
		console.warn(`Code scan error = ${error}`);
		document.getElementById("output").innerText = error;
	}

	let html5QrcodeScanner = new Html5QrcodeScanner(
		"scan-challenge",
		{ fps: 10, qrbox: {width: 600, height: 600} },
		/* verbose= */ false);
	html5QrcodeScanner.render(onScanSuccess, onScanFailure);
})

document.getElementById("receiver-input").addEventListener("click", async ()=>{
	let e = prompt("Paste the challenge code");
	let target = document.getElementById("qr-response");
	let code = await createResponse({type:"offer", sdp:decodeCode(e)});
	await navigator.clipboard.writeText(encodeCode(code.sdp)).catch(() => {});
	new QRCode(target, {
		text: code.sdp,
		width: 2600,
		height: 2600,
		colorDark: "#000055",
		colorLight: "#ffffff",
		correctLevel: QRCode.CorrectLevel.L
	});
	target.onclick = ()=>{
		target.innerHTML = "";
		target.onclick = undefined;
	}
});
