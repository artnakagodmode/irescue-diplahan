let broadcastAudio: HTMLAudioElement | null = null;
let criticalFloodAudio: HTMLAudioElement | null = null;
let broadcastSoundEnabled = false;

function getBroadcastAudio(isCriticalFlood: boolean) {
  if (isCriticalFlood) {
    if (!criticalFloodAudio) {
      criticalFloodAudio = new Audio('/alarm-siren.mp3');
      criticalFloodAudio.preload = 'auto';
    }
    return criticalFloodAudio;
  }

  if (!broadcastAudio) {
    broadcastAudio = new Audio('/water-level-alert.mp3');
    broadcastAudio.preload = 'auto';
  }

  return broadcastAudio;
}

export function isBroadcastSoundEnabled() {
  return broadcastSoundEnabled;
}

export async function playBroadcastSound(isCriticalFlood = false) {
  const audio = getBroadcastAudio(isCriticalFlood);
  audio.currentTime = 0;
  await audio.play();
}

export async function enableBroadcastSound() {
  await playBroadcastSound();
  broadcastSoundEnabled = true;
}
