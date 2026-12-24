import { useEffect, useRef, useState } from 'preact/hooks';
import { readPicture } from '../domain/barcode';
import { Field, Icon, Sheet, Text } from './kit';

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> };

/** The phone's own reader where there is one (most Android phones); otherwise the small one built into the app. */
const nativeReader = () => (window as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
/** Square codes can only be read by phones that have their own reader. Others type the code. */
export async function canScanQr(): Promise<boolean> {
  return !!navigator.mediaDevices && ((await nativeReader()?.getSupportedFormats().catch(() => [])) ?? []).includes('qr_code');
}
async function makeReader(qr: boolean): Promise<(video: HTMLVideoElement) => Promise<string | null>> {
  const Native = nativeReader();
  const formats = Native ? await Native.getSupportedFormats().catch(() => []) : [];
  if (Native && qr) {
    const detector = new Native({ formats: ['qr_code'] });
    return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  if (Native && formats.includes('ean_13')) {
    const detector = new Native({ formats: formats.filter((f) => ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'].includes(f)) });
    return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  const canvas = document.createElement('canvas');
  const paint = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    // Only the middle strip, which is what the frame on screen shows.
    const [w, h] = [video.videoWidth, video.videoHeight];
    canvas.width = Math.min(960, w);
    canvas.height = Math.round((canvas.width / w) * h * 0.4);
    paint.drawImage(video, 0, h * 0.3, w, h * 0.4, 0, 0, canvas.width, canvas.height);
    return readPicture(paint.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  };
}

/** The camera is on only while this sheet is open. No picture is kept. */
export function ScanSheet({ onCode, onClose, qr = false }: { onCode: (code: string) => void; onClose: () => void; qr?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState('');
  const [typed, setTyped] = useState('');
  const [light, setLight] = useState<{ on: boolean; set: (on: boolean) => void } | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | undefined;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setProblem('This phone cannot use the camera here. Type the numbers instead.');
      try {
        const found = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        stream = found;
        if (stopped) return stop();
        const v = video.current!;
        v.srcObject = found;
        await v.play();
        const track = found.getVideoTracks()[0]!;
        if ((track.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) {
          const set = (on: boolean) => {
            void track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).catch(() => undefined);
            setLight({ on, set });
          };
          setLight({ on: false, set });
        }
        const read = await makeReader(qr);
        const look = async () => {
          if (stopped) return;
          const code = v.videoWidth ? await read(v).catch(() => null) : null;
          if (stopped) return;
          if (code) {
            stop();
            navigator.vibrate?.(40);
            onCode(code);
          } else timer = window.setTimeout(look, 150);
        };
        void look();
      } catch (e) {
        if (stopped) return;
        setProblem((e as Error).name === 'NotAllowedError'
          ? 'The camera is not allowed. Allow it in your phone settings, or type the numbers below.'
          : 'The camera did not open. Type the numbers below.');
      }
    })();
    return stop;
  }, []);
  return (
    <Sheet title={qr ? 'Scan the code' : 'Scan barcode'} onClose={onClose}>
      {problem ? <p class="error" role="alert">{problem}</p> : (
        <>
          <div class="camera">
            <video ref={video} playsInline muted aria-label="Camera" />
            {light && <button class="btn" aria-pressed={light.on} onClick={() => light.set(!light.on)}><Icon name="sun" /> Light</button>}
          </div>
          <p class="center muted">{qr ? 'Point the camera at the square on the owner’s phone.' : 'Hold the barcode inside the frame, about a hand away.'}</p>
        </>
      )}
      {!qr && <form class="row" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onCode(typed.trim()); }}>
        <div class="grow"><Field label="Or type the numbers"><Text value={typed} onValue={setTyped} inputMode="numeric" /></Field></div>
        <button class="btn main" type="submit">Find</button>
      </form>}
    </Sheet>
  );
}
