import type { JitsiCredentials } from '@/api/liveStudioApi';

/** Accept only an HTTPS origin supplied by the configured meeting service. */
export function jitsiOrigin(domain: string): string {
  const value = domain.trim();
  const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The configured video service address is invalid.');
  }
  return url.origin;
}

/** Escape values for an inline script, including HTML closing tags and JS separators. */
function scriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function buildJitsiEmbed(credentials: JitsiCredentials): { html: string; origin: string } {
  const origin = jitsiOrigin(credentials.domain);
  const domain = new URL(origin).host;
  const options = scriptValue({ roomName: credentials.room, jwt: credentials.token });
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" /><style>html,body{height:100%;width:100%;margin:0;background:#050814}body{display:flex;flex-direction:column}#meeting{flex:1;min-height:0;width:100%}iframe{border:0}.layouts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px;color:white;font:14px sans-serif}.layouts button,.breakouts button{border:1px solid #a78bfa;background:#251d42;color:white;border-radius:8px;padding:6px 10px}.breakouts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px;color:white;font:14px sans-serif}.breakouts input{min-width:110px;max-width:170px;padding:6px;border-radius:6px;border:1px solid #a78bfa}#rooms{display:flex;flex-wrap:wrap;gap:6px}#video-participants{max-height:120px;overflow:auto;min-width:180px}#video-participants>div{display:flex;align-items:center;gap:8px;padding:4px}#video-participants button{border:1px solid #a78bfa;background:#251d42;color:white;border-radius:8px;padding:6px 10px}</style></head><body><div class="layouts" role="group" aria-label="Video layout"><span>Layout</span><button id="layout-1" type="button">Focus</button><button id="layout-4" type="button">4 tiles</button><button id="layout-9" type="button">9 tiles</button></div><div class="layouts" role="group" aria-label="Video controls"><button id="toggle-mic" type="button">Microphone</button><button id="toggle-camera" type="button">Camera</button><button id="toggle-share" type="button">Share screen</button><button id="toggle-participants" type="button">Participants</button><button id="raise-hand" type="button">Raise or lower hand</button><span id="moderator-toolbar" hidden><button id="mute-everyone" type="button">Mute everyone</button><button id="start-recording" type="button">Start recording</button><button id="stop-recording" type="button">Stop recording</button><button id="stop-spotlight" type="button">Stop spotlight</button><span id="spotlight-status" aria-live="polite"></span><span id="recording-status" aria-live="polite"></span></span></div><div class="breakouts" role="group" aria-label="Video breakout rooms"><span>Video rooms</span><span id="rooms">No video breakout rooms</span><button id="main-room" type="button">Main room</button><span id="moderator-controls" hidden><input id="room-name" aria-label="Video breakout room name" maxlength="80" placeholder="Room name"><button id="create-room" type="button">Create video room</button></span><span id="room-status" aria-live="polite"></span></div><div class="layouts" role="region" aria-label="Video participants"><strong>Video participants</strong><div id="video-participants" aria-live="polite">No video participants yet.</div></div><div id="meeting"></div><script src="${origin}/external_api.js"></script><script>
    (function () {
      function notify(type) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({type:type})); else window.parent.postMessage({source:'thinkz-jitsi',type:type}, '*'); }
      if (typeof JitsiMeetExternalAPI !== 'function') { notify('load-error'); return; }
      const options = ${options};
      options.parentNode = document.getElementById('meeting');
      options.width = '100%'; options.height = '100%';
      options.configOverwrite = { prejoinPageEnabled: false, startWithAudioMuted: true, startWithVideoMuted: false, tileView: { numberOfVisibleTiles: 9 } };
      options.interfaceConfigOverwrite = { TILE_VIEW_MAX_COLUMNS: 3 };
      let api;
      try { api = new JitsiMeetExternalAPI(${scriptValue(domain)}, options); } catch (_) { notify('load-error'); return; }
      [1, 4, 9].forEach(function (count) {
        document.getElementById('layout-' + count).addEventListener('click', function () {
          if (count > 1) api.executeCommand('overwriteConfig', { tileView: { numberOfVisibleTiles: count } });
          api.executeCommand('setTileView', count > 1);
        });
      });
      [['toggle-mic','toggleAudio'], ['toggle-camera','toggleVideo'], ['toggle-share','toggleShareScreen']].forEach(function (control) {
        document.getElementById(control[0]).addEventListener('click', function () { api.executeCommand(control[1]); });
      });
      let participantsOpen = false;
      let isModerator = false;
      const startRecording = document.getElementById('start-recording');
      const stopRecording = document.getElementById('stop-recording');
      const recordingStatus = document.getElementById('recording-status');
      startRecording.addEventListener('click', function () {
        if (!isModerator || !window.confirm('Start recording this meeting? Make sure participants have been informed.')) return;
        api.executeCommand('startRecording', { mode: 'file' });
        recordingStatus.textContent = 'Recording requested; waiting for the video service.';
      });
      stopRecording.addEventListener('click', function () {
        if (!isModerator) return;
        api.executeCommand('stopRecording', 'file');
        recordingStatus.textContent = 'Stop requested; waiting for the video service.';
      });
      api.addListener('recordingStatusChanged', function (event) {
        if (!event || event.mode !== 'file') return;
        recordingStatus.textContent = event.error ? 'Recording failed. Check the video service.' : (event.on ? 'Recording is active.' : 'Recording is stopped.');
      });
      let localParticipantId = null;
      let rosterVersion = 0;
      let conferenceEpoch = 0;
      const participants = new Map();
      const participantChanges = new Map();
      function renderParticipants() {
        const list = document.getElementById('video-participants');
        list.replaceChildren();
        if (!participants.size) { list.textContent = 'No video participants yet.'; return; }
        participants.forEach(function (person, id) {
          const row = document.createElement('div');
          const label = document.createElement('span');
          label.textContent = String(person.name || 'Participant') + (id === localParticipantId ? ' (you)' : '') + (person.raised ? ' · Hand raised' : '');
          row.appendChild(label);
          if (isModerator && id !== localParticipantId && localParticipantId) {
            const mute = document.createElement('button'); mute.type = 'button'; mute.textContent = 'Mute';
            mute.setAttribute('aria-label', 'Mute ' + String(person.name || 'participant'));
            mute.addEventListener('click', function () { if (isModerator && participants.has(id) && id !== localParticipantId) api.executeCommand('muteRemoteParticipant', id, 'audio'); });
            const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove';
            remove.setAttribute('aria-label', 'Remove ' + String(person.name || 'participant'));
            remove.addEventListener('click', function () {
              if (isModerator && participants.has(id) && id !== localParticipantId && window.confirm('Remove ' + String(person.name || 'this participant') + ' from the video meeting?')) api.executeCommand('kickParticipant', id);
            });
            const spotlight = document.createElement('button'); spotlight.type = 'button'; spotlight.textContent = 'Spotlight';
            spotlight.setAttribute('aria-label', 'Spotlight ' + String(person.name || 'participant'));
            spotlight.addEventListener('click', function () {
              if (!isModerator || !participants.has(id)) return;
              api.executeCommand('pinParticipant', id);
              api.executeCommand('setFollowMe', true);
              document.getElementById('spotlight-status').textContent = 'Spotlight requested; participants follow the moderator view when supported.';
            });
            row.appendChild(mute); row.appendChild(remove); row.appendChild(spotlight);
          }
          list.appendChild(row);
        });
      }
      function addParticipant(event) {
        if (!event || typeof event.id !== 'string' || !event.id) return;
        const previous = participants.get(event.id) || {};
        participants.set(event.id, { name: event.displayName || previous.name || 'Participant', raised: previous.raised || false });
        rosterVersion++; participantChanges.set(event.id, rosterVersion); renderParticipants();
      }
      api.addListener('participantJoined', addParticipant);
      function removeParticipant(id) {
        if (typeof id !== 'string' || !id) return;
        participants.delete(id); rosterVersion++; participantChanges.set(id, rosterVersion); renderParticipants();
      }
      api.addListener('participantLeft', function (event) { if (event) removeParticipant(event.id); });
      api.addListener('participantKickedOut', function (event) { if (event && event.kicked) removeParticipant(event.kicked.id); });
      api.addListener('raiseHandUpdated', function (event) {
        if (!event || typeof event.id !== 'string' || !event.id) return;
        const person = participants.get(event.id) || { name: 'Participant' };
        person.raised = Boolean(event.handRaised); participants.set(event.id, person);
        rosterVersion++; participantChanges.set(event.id, rosterVersion); renderParticipants();
      });
      api.addListener('videoConferenceLeft', function () {
        conferenceEpoch++; localParticipantId = null; isModerator = false; participants.clear(); participantChanges.clear(); rosterVersion++;
        recordingStatus.textContent = '';
        document.getElementById('moderator-controls').hidden = true;
        document.getElementById('moderator-toolbar').hidden = true;
        renderParticipants();
      });
      document.getElementById('raise-hand').addEventListener('click', function () { api.executeCommand('toggleRaiseHand'); });
      document.getElementById('toggle-participants').addEventListener('click', function () {
        participantsOpen = !participantsOpen; api.executeCommand('toggleParticipantsPane', participantsOpen);
      });
      api.addListener('participantsPaneToggled', function (event) { if (event && typeof event.open === 'boolean') participantsOpen = event.open; });
      document.getElementById('mute-everyone').addEventListener('click', function () { if (isModerator) api.executeCommand('muteEveryone', 'audio'); });
      document.getElementById('stop-spotlight').addEventListener('click', function () {
        if (!isModerator) return;
        api.executeCommand('setFollowMe', false);
        api.executeCommand('pinParticipant', null);
        document.getElementById('spotlight-status').textContent = 'Spotlight removal requested.';
      });
      document.getElementById('main-room').addEventListener('click', function () {
        api.executeCommand('joinBreakoutRoom');
      });
      document.getElementById('create-room').addEventListener('click', function () {
        if (!isModerator) return;
        const input = document.getElementById('room-name');
        const name = input.value.trim();
        if (!name) { document.getElementById('room-status').textContent = 'Enter a room name.'; return; }
        api.executeCommand('addBreakoutRoom', name);
        input.value = '';
        document.getElementById('room-status').textContent = 'Request sent. The room appears when Jitsi confirms it.';
      });
      api.addListener('participantRoleChanged', function (event) {
        isModerator = Boolean(event && event.role === 'moderator');
        document.getElementById('moderator-controls').hidden = !isModerator;
        document.getElementById('moderator-toolbar').hidden = !isModerator;
        renderParticipants();
      });
      function renderRooms(rooms) {
        const list = document.getElementById('rooms');
        list.replaceChildren();
        const entries = Object.values(rooms || {}).filter(function (room) { return room && !room.isMainRoom && typeof room.id === 'string'; });
        if (!entries.length) { list.textContent = 'No video breakout rooms'; return; }
        entries.forEach(function (room) {
          const button = document.createElement('button'); button.type = 'button';
          button.textContent = 'Join ' + String(room.name || 'video room');
          button.addEventListener('click', function () { api.executeCommand('joinBreakoutRoom', room.id); });
          list.appendChild(button);
        });
        document.getElementById('room-status').textContent = '';
      }
      api.addListener('breakoutRoomsUpdated', renderRooms);
      api.addListener('videoConferenceJoined', function (event) {
        const epoch = ++conferenceEpoch;
        localParticipantId = event && event.id || null;
        addParticipant(event);
        const version = rosterVersion;
        if (typeof api.getRoomsInfo === 'function') api.getRoomsInfo().then(function (result) {
          if (epoch !== conferenceEpoch) return;
          renderRooms(result.rooms || []);
          const rooms = Object.values(result.rooms || {});
          const current = rooms.find(function (room) { return room && Array.isArray(room.participants) && room.participants.some(function (person) { return person.id === localParticipantId; }); });
          if (current) current.participants.forEach(function (person) {
            if (person && typeof person.id === 'string' && !participants.has(person.id) && (participantChanges.get(person.id) || 0) <= version) addParticipant(person);
          });
        }).catch(function () {});
      });
      api.addListener('cameraError', function () { notify('camera-error'); });
      api.addListener('micError', function () { notify('microphone-error'); });
      api.addListener('peerConnectionFailure', function () { notify('connection-failed'); });
      window.addEventListener('pagehide', function () { api.dispose(); });
    })();
  </script></body></html>`;
  return { html, origin };
}
