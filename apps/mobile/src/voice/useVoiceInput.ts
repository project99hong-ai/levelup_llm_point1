import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

type SpeechResultList = ArrayLike<ArrayLike<{ transcript: string }>>;

type Recognizer = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: SpeechResultList }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type RecognizerCtor = new () => Recognizer;

function nativeRecognizerCtor(): RecognizerCtor | null {
  try {
    // Throws in Expo Go, which doesn't ship the native module; needs a dev build.
    return require('expo-speech-recognition').ExpoWebSpeechRecognition as RecognizerCtor;
  } catch {
    return null;
  }
}

function recognizerCtor(): RecognizerCtor | null {
  if (Platform.OS !== 'web') return nativeRecognizerCtor();
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Korean speech-to-text: Web Speech API on web, expo-speech-recognition on native dev builds. */
export function useVoiceInput() {
  const [listening, setListening] = useState(false);
  const recRef = useRef<Recognizer | null>(null);
  const supported = recognizerCtor() !== null;

  useEffect(() => () => recRef.current?.abort(), []);

  const start = useCallback((onText: (text: string) => void) => {
    const Ctor = recognizerCtor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = 'ko-KR';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (event) => {
      let text = '';
      for (let i = 0; i < event.results.length; i += 1) text += event.results[i][0].transcript;
      onText(text.trim());
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
    };
    rec.onerror = rec.onend;
    recRef.current = rec;
    setListening(true);
    rec.start();
  }, []);

  const stop = useCallback(() => recRef.current?.stop(), []);

  return { supported, listening, start, stop };
}
