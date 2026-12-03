let broadcastAudio: HTMLAudioElement | null = null;
let broadcastSoundEnabled = false;

function getBroadcastAudio() {
  if (!broadcastAudio) {
    broadcastAudio = new Audio('/water-level-alert.mp3');
    broadcastAudio.preload = 'auto';
  }
  return broadcastAudio;
}

export function isBroadcastSoundEnabled() {
  return broadcastSoundEnabled;
}

export async function playBroadcastSound() {
  const audio = getBroadcastAudio();
  audio.currentTime = 0;
  await audio.play();
}

export async function enableBroadcastSound() {
  await playBroadcastSound();
  broadcastSoundEnabled = true;
}
