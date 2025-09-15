// Minimal MIDI input logger
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Card, CardContent } from "@/components/ui/card";
import * as Tone from "tone";

// Web MIDI API type declarations
declare global {
  interface Navigator {
    requestMIDIAccess(options?: MIDIOptions): Promise<MIDIAccess>;
  }
}

interface MIDIOptions {
  sysex?: boolean;
}

interface MIDIAccess {
  inputs: Map<string, MIDIInput>;
  outputs: Map<string, MIDIOutput>;
  onstatechange: ((event: MIDIConnectionEvent) => void) | null;
}

interface MIDIPort {
  id: string;
  manufacturer: string;
  name: string;
  state: string;
}

interface MIDIInput extends MIDIPort {
  onmidimessage: ((event: MIDIMessageEvent) => void) | null;
}

interface MIDIOutput extends MIDIPort {
  send(data: number[]): void;
}

interface MIDIMessageEvent {
  data: Uint8Array;
}

interface MIDIConnectionEvent {
  port: MIDIPort;
}

interface RecordedNote {
  note: string;
  octave: number;
  timestamp: number;
}

interface MIDIDevice {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
  type: 'input' | 'output';
}

export default function Home() {

  const [sampler, setSampler] = useState<Tone.Sampler | null>(null);
  const [masterVolume, setMasterVolume] = useState(70);
  const [isMuted, setIsMuted] = useState(false);
  const [currentOctave, setCurrentOctave] = useState(4);
  const [isRecording, setIsRecording] = useState(false);
  const [recordedNotes, setRecordedNotes] = useState<RecordedNote[]>([]);
  const [currentNote, setCurrentNote] = useState("-");
  const [isLoading, setIsLoading] = useState(true);
  const [audioStatus, setAudioStatus] = useState("Loading piano samples...");
  const [recordingDuration, setRecordingDuration] = useState("00:00");
  const [samplesLoaded, setSamplesLoaded] = useState(false);
  
  // MIDI States
  const [midiAccess, setMidiAccess] = useState<MIDIAccess | null>(null);
  const [midiDevices, setMidiDevices] = useState<MIDIDevice[]>([]);
  const [selectedInputDevice, setSelectedInputDevice] = useState<string | null>(null);
  const [selectedOutputDevice, setSelectedOutputDevice] = useState<string | null>(null);
  const [midiStatus, setMidiStatus] = useState("Checking MIDI...");
  const [connectedDeviceCount, setConnectedDeviceCount] = useState(0);
  
  const pressedKeysRef = useRef(new Set<string>());
  const recordingStartTime = useRef<number>(0);
  const recordingInterval = useRef<NodeJS.Timeout>();
  const midiOutputRef = useRef<MIDIOutput | null>(null);
  const activeMidiNotes = useRef(new Set<number>());
  const gainNode = useRef<Tone.Gain | null>(null);

  // Note frequency mapping
  const noteFrequencies: Record<string, number> = {
    'C': 261.63,
    'C#': 277.18,
    'D': 293.66,
    'D#': 311.13,
    'E': 329.63,
    'F': 349.23,
    'F#': 369.99,
    'G': 392.00,
    'G#': 415.30,
    'A': 440.00,
    'A#': 466.16,
    'B': 493.88
  };

  // Keyboard mapping
  const keyMap: Record<string, string> = {
    'q': 'C',
    'w': 'D',
    'e': 'E',
    'r': 'F',
    't': 'G',
    'y': 'A',
    'u': 'B',
    'i': 'C',
    '2': 'C#',
    '3': 'D#',
    '5': 'F#',
    '6': 'G#',
    '7': 'A#'
  };

  // Piano key layout
  const whiteKeys = ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C'];
  const blackKeys = [
    { note: 'C#', left: '10.71%' },
    { note: 'D#', left: '24.99%' },
    { note: 'F#', left: '53.55%' },
    { note: 'G#', left: '67.83%' },
    { note: 'A#', left: '82.11%' }
  ];

  const keyboardMapping: Record<string, string> = {
    'C': 'q', 'D': 'w', 'E': 'e', 'F': 'r', 'G': 't', 'A': 'y', 'B': 'u',
    'C#': '2', 'D#': '3', 'F#': '5', 'G#': '6', 'A#': '7'
  };

  // MIDI note number to note name conversion
  const midiNoteToNoteName = (midiNote: number): { note: string; octave: number } => {
    const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const octave = Math.floor(midiNote / 12) - 1;
    const note = noteNames[midiNote % 12];
    return { note, octave };
  };

  // Note name to MIDI note number conversion
  const noteNameToMidiNote = (note: string, octave: number): number => {
    const noteValues: Record<string, number> = {
      'C': 0, 'C#': 1, 'D': 2, 'D#': 3, 'E': 4, 'F': 5,
      'F#': 6, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11
    };
    return (octave + 1) * 12 + noteValues[note];
  };

  // Initialize MIDI Access
  const initializeMIDI = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator) {
        const access = await (navigator as any).requestMIDIAccess({ sysex: false });
        setMidiAccess(access);
        setMidiStatus("MIDI Ready");
        
        // We'll set up devices later after other functions are defined
        setTimeout(() => updateMIDIDevices(access), 100);
        
        // Listen for device changes
        access.onstatechange = () => {
          updateMIDIDevices(access);
        };
      } else {
        setMidiStatus("MIDI Not Supported");
      }
    } catch (error) {
      console.error('MIDI initialization failed:', error);
      setMidiStatus("MIDI Error");
    }
  }, []);

  // Send MIDI output message
  const sendMIDIMessage = useCallback((note: string, octave: number, velocity: number = 100, isNoteOn: boolean = true) => {
    if (!midiOutputRef.current) return;
    
    const midiNote = noteNameToMidiNote(note, octave);
    const command = isNoteOn ? 144 : 128; // Note On : Note Off
    const actualVelocity = isNoteOn ? velocity : 0;
    
    try {
      midiOutputRef.current.send([command, midiNote, actualVelocity]);
    } catch (error) {
      console.error('Failed to send MIDI message:', error);
    }
  }, []);

  // Initialize Tone.js Audio with Salamander Grand Piano
  const initializeAudio = useCallback(async () => {
    if (sampler) return;
    
    try {
      await Tone.start();
      setAudioStatus("Loading piano samples...");
      
      // Create gain node for volume control
      const gain = new Tone.Gain(0.7).toDestination();
      gainNode.current = gain;
      
      // Create a more reliable piano sample setup
      // Using key samples for better performance
      const urls = {
        'C1': 'https://tonejs.github.io/audio/salamander/C1.mp3',
        'C2': 'https://tonejs.github.io/audio/salamander/C2.mp3',
        'C3': 'https://tonejs.github.io/audio/salamander/C3.mp3',
        'C4': 'https://tonejs.github.io/audio/salamander/C4.mp3',
        'C5': 'https://tonejs.github.io/audio/salamander/C5.mp3',
        'C6': 'https://tonejs.github.io/audio/salamander/C6.mp3',
        'C7': 'https://tonejs.github.io/audio/salamander/C7.mp3',
        'F#1': 'https://tonejs.github.io/audio/salamander/Fs1.mp3',
        'F#2': 'https://tonejs.github.io/audio/salamander/Fs2.mp3',
        'F#3': 'https://tonejs.github.io/audio/salamander/Fs3.mp3',
        'F#4': 'https://tonejs.github.io/audio/salamander/Fs4.mp3',
        'F#5': 'https://tonejs.github.io/audio/salamander/Fs5.mp3',
        'F#6': 'https://tonejs.github.io/audio/salamander/Fs6.mp3',
        'F#7': 'https://tonejs.github.io/audio/salamander/Fs7.mp3'
      };
      
      // Create the sampler with grand piano samples
      const pianoSampler = new Tone.Sampler({
        urls,
        release: 1.5,
        attack: 0.01,
        onload: () => {
          console.log('🎹 Salamander Grand Piano samples loaded!');
          setSamplesLoaded(true);
          setAudioStatus("Studio Grand Piano Ready");
          setIsLoading(false);
        },
        onerror: (error) => {
          console.error('Error loading piano samples:', error);
          // Fallback: create a basic oscillator-based sampler
          const fallbackSampler = new Tone.Synth({
            oscillator: {
              type: 'sine'
            },
            envelope: {
              attack: 0.01,
              decay: 0.3,
              sustain: 0.3,
              release: 1
            }
          }).connect(gain);
          setSampler(fallbackSampler as any);
          setSamplesLoaded(true);
          setAudioStatus("Basic Piano Ready (samples failed)");
          setIsLoading(false);
        }
      }).connect(gain);
      
      setSampler(pianoSampler);
      
    } catch (error) {
      console.error('Error initializing Tone.js:', error);
      setAudioStatus("Audio Error");
      setIsLoading(false);
    }
  }, [sampler]);

  // Update volume when masterVolume changes
  useEffect(() => {
    if (gainNode.current && !isMuted) {
      const volume = (masterVolume / 100) * 0.7;
      gainNode.current.gain.rampTo(volume, 0.1);
    } else if (gainNode.current && isMuted) {
      gainNode.current.gain.rampTo(0, 0.1);
    }
  }, [masterVolume, isMuted]);

  // Play note function with Tone.js
  const playNote = useCallback((note: string, octave: number = currentOctave, fromMIDI: boolean = false, duration: string = '8n') => {
    if (!sampler || !samplesLoaded) {
      console.warn('Piano samples not loaded yet');
      return;
    }
    try {
      // Convert note to Tone.js format (e.g., "C4", "F#5")
      const toneNote = note + octave;
      setCurrentNote(toneNote);
      // Play the note using the sampler
      if ('triggerAttackRelease' in sampler) {
        sampler.triggerAttackRelease(toneNote, duration);
      } else {
        // Fallback for synth
        (sampler as any).triggerAttackRelease(toneNote, duration);
      }
      // Send MIDI output if not from MIDI input
      if (!fromMIDI) {
        sendMIDIMessage(note, octave, 100, true);
        // Send note off after a short delay
        setTimeout(() => {
          sendMIDIMessage(note, octave, 0, false);
        }, 300);
      }
      if (isRecording) {
        setRecordedNotes(prev => [...prev, {
          note,
          octave,
          timestamp: Date.now()
        }]);
      }
    } catch (error) {
      console.error('Error playing note:', error);
    }
  }, [sampler, samplesLoaded, currentOctave, isRecording, sendMIDIMessage]);

  // MIDI input: print and play note, and animate pressed key
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) return;
    let midiAccess = null;
    let inputs = [];
    const onMIDIMessage = (event) => {
      const [command, midiNote, velocity] = event.data;
      if (command === 144 && velocity > 0) {
        const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
        const note = noteNames[midiNote % 12];
        const octave = Math.floor(midiNote / 12) - 1;
        console.log(`MIDI Key Pressed: note=${note}, octave=${octave}, midiNote=${midiNote}, velocity=${velocity}`);
        playNote(note, octave, true);
        // Animate the corresponding key if visible
        const noteWithOctave = note + octave;
        const keyElement = document.querySelector(`[data-note="${noteWithOctave}"]`);
        if (keyElement) {
          keyElement.classList.add('pressed');
          setTimeout(() => keyElement.classList.remove('pressed'), 150);
        }
      }
    };
    navigator.requestMIDIAccess().then((access) => {
      midiAccess = access;
      inputs = Array.from(midiAccess.inputs.values());
      inputs.forEach((input) => {
        input.onmidimessage = onMIDIMessage;
      });
      midiAccess.onstatechange = () => {
        inputs = Array.from(midiAccess.inputs.values());
        inputs.forEach((input) => {
          input.onmidimessage = onMIDIMessage;
        });
      };
    });
    return () => {
      if (inputs.length) inputs.forEach((input) => (input.onmidimessage = null));
    };
  }, [playNote]);

  // Visual feedback for key press
  const pressKey = useCallback((keyElement: HTMLElement) => {
    keyElement.classList.add('pressed');
    setTimeout(() => {
      keyElement.classList.remove('pressed');
    }, 150);
  }, []);

  // Handle keyboard input
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (keyMap[key] && !pressedKeysRef.current.has(key)) {
        pressedKeysRef.current.add(key);
        const note = keyMap[key];
        playNote(note);
        
        // Visual feedback
        const keyElement = document.querySelector(`[data-key="${key}"]`) as HTMLElement;
        if (keyElement) {
          pressKey(keyElement);
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      pressedKeysRef.current.delete(key);
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, [keyMap, playNote, pressKey]);

  // Recording timer
  useEffect(() => {
    if (isRecording) {
      recordingStartTime.current = Date.now();
      recordingInterval.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordingStartTime.current) / 1000);
        const minutes = Math.floor(elapsed / 60);
        const seconds = elapsed % 60;
        setRecordingDuration(`${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`);
      }, 1000);
    } else {
      if (recordingInterval.current) {
        clearInterval(recordingInterval.current);
      }
    }

    return () => {
      if (recordingInterval.current) {
        clearInterval(recordingInterval.current);
      }
    };
  }, [isRecording]);

  // Handle mute toggle
  const handleMuteToggle = () => {
    setIsMuted(!isMuted);
  };

  // Handle recording toggle
  const handleRecordingToggle = () => {
    if (isRecording) {
      setIsRecording(false);
      setRecordingDuration("00:00");
    } else {
      setRecordedNotes([]);
      setIsRecording(true);
    }
  };

  // Update MIDI devices list
  const updateMIDIDevices = useCallback((access: MIDIAccess) => {
    const devices: MIDIDevice[] = [];
    let connectedCount = 0;
    
    // Input devices
    access.inputs.forEach((input: any) => {
      if (input.state === 'connected') {
        devices.push({
          id: input.id!,
          name: input.name || 'Unknown Device',
          manufacturer: input.manufacturer || 'Unknown',
          state: input.state,
          type: 'input'
        });
        connectedCount++;
        // Only set handler for selected input device
        if (selectedInputDevice && input.id === selectedInputDevice) {
          input.onmidimessage = handleMIDIMessage;
        } else {
          input.onmidimessage = null;
        }
      }
    });
    
    // Output devices
    access.outputs.forEach((output: any) => {
      if (output.state === 'connected') {
        devices.push({
          id: output.id!,
          name: output.name || 'Unknown Device',
          manufacturer: output.manufacturer || 'Unknown',
          state: output.state,
          type: 'output'
        });
        connectedCount++;
      }
    });
    
    setMidiDevices(devices);
    setConnectedDeviceCount(connectedCount);
    
    // Auto-select first available output device
    if (!selectedOutputDevice && devices.find(d => d.type === 'output')) {
      const firstOutput = devices.find(d => d.type === 'output');
      if (firstOutput) {
        setSelectedOutputDevice(firstOutput.id);
        const outputPort = access.outputs.get(firstOutput.id);
        if (outputPort) {
          midiOutputRef.current = outputPort;
        }
      }
    }
  }, [selectedOutputDevice]);

  // Handle incoming MIDI messages
  const handleMIDIMessage = useCallback((message: MIDIMessageEvent) => {
    const data = Array.from(message.data);
    const [command, midiNote, velocity] = data;
    const { note, octave } = midiNoteToNoteName(midiNote);
    if (command === 144 && velocity > 0) { // Note On
      console.log(`MIDI Key Pressed: note=${note}, octave=${octave}, midiNote=${midiNote}, velocity=${velocity}`);
    }
    // ...existing code...
  }, [playNote, pressKey]);

  // Play recorded notes
  const playRecording = () => {
    if (recordedNotes.length === 0) return;
    
    const startTime = recordedNotes[0].timestamp;
    recordedNotes.forEach((noteData, index) => {
      setTimeout(() => {
        playNote(noteData.note, noteData.octave);
      }, noteData.timestamp - startTime);
    });
  };

  // Play chord
  const playChord = (chordType: string) => {
    const chords: Record<string, string[]> = {
      'C-major': ['C', 'E', 'G'],
      'G-major': ['G', 'B', 'D'],
      'F-major': ['F', 'A', 'C']
    };
    
    const notes = chords[chordType];
    if (notes) {
      notes.forEach((note, index) => {
        setTimeout(() => playNote(note), index * 50);
      });
    }
  };

  // Initialize audio and MIDI on first interaction
  useEffect(() => {
    const handleFirstInteraction = () => {
      initializeAudio();
      initializeMIDI();
    };

    document.addEventListener('click', handleFirstInteraction, { once: true });
    document.addEventListener('keydown', handleFirstInteraction, { once: true });

    return () => {
      document.removeEventListener('click', handleFirstInteraction);
      document.removeEventListener('keydown', handleFirstInteraction);
    };
  }, [initializeAudio, initializeMIDI]);

  // Handle MIDI device selection
  const handleMIDIDeviceSelect = useCallback((deviceId: string, type: 'input' | 'output') => {
    if (!midiAccess) return;
    
    if (type === 'output') {
      setSelectedOutputDevice(deviceId);
      const outputPort = midiAccess.outputs.get(deviceId);
      if (outputPort) {
        midiOutputRef.current = outputPort;
      }
    } else {
      setSelectedInputDevice(deviceId);
    }
  }, [midiAccess]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 to-slate-200 p-4">
      {/* Header Section */}
      <header className="max-w-6xl mx-auto mb-8">
        <div className="text-center mb-6">
          <h1 className="text-4xl md:text-5xl font-bold bg-gradient-to-r from-gray-800 via-gray-700 to-gray-800 bg-clip-text text-transparent mb-2">
            🎹 Interactive Piano Studio
          </h1>
          <p className="text-lg text-gray-600">
            Play with keyboard, mouse, or MIDI devices • Professional sounds • USB OTG compatible
          </p>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-col md:flex-row justify-between items-center gap-4 gradient-card rounded-xl p-4 shadow-lg card-hover shimmer">
          
          {/* Volume Control */}
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-gray-700">Volume:</span>
            <div className="volume-control p-1">
              <Slider
                value={[masterVolume]}
                onValueChange={(value) => setMasterVolume(value[0])}
                max={100}
                step={1}
                className="w-24"
                data-testid="volume-slider"
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleMuteToggle}
              className="p-2 hover:bg-gray-100 rounded-lg ripple"
              data-testid="button-mute"
            >
              <span className="text-xl">{isMuted ? '🔇' : '🔊'}</span>
            </Button>
          </div>

          {/* Loading Status */}
          {isLoading && (
            <div className="flex items-center gap-2" data-testid="loading-status">
              <div className="loading-indicator w-3 h-3 bg-primary rounded-full"></div>
              <span className="text-sm text-gray-600">{audioStatus}</span>
            </div>
          )}
          
          {/* Sample Loading Progress */}
          {samplesLoaded && !isLoading && (
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-green-500 rounded-full animate-pulse"></div>
              <span className="text-sm text-green-600 font-medium">🎹 Studio Grand Piano</span>
            </div>
          )}

          {/* Octave Selector */}
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-gray-700">Octave:</span>
            <div className="flex bg-gray-100 rounded-lg p-1">
              {[3, 4, 5].map((octave) => (
                <Button
                  key={octave}
                  variant="ghost"
                  size="sm"
                  onClick={() => setCurrentOctave(octave)}
                  className={`octave-button ripple px-3 py-1 text-sm rounded-md ${
                    currentOctave === octave ? 'active bg-primary text-primary-foreground' : ''
                  }`}
                  data-testid={`button-octave-${octave}`}
                >
                  {octave}
                </Button>
              ))}
            </div>
          </div>

          {/* MIDI Status */}
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-gray-700">MIDI:</span>
            <div className="flex items-center gap-2">
              <div 
                className={`w-3 h-3 rounded-full ${
                  midiStatus === 'MIDI Ready' ? 'bg-green-500' : 
                  midiStatus === 'MIDI Error' ? 'bg-red-500' : 
                  midiStatus === 'MIDI Not Supported' ? 'bg-gray-500' : 'bg-yellow-500'
                }`}
                data-testid="status-midi"
              ></div>
              <span className="text-xs text-gray-600">
                {connectedDeviceCount > 0 ? `${connectedDeviceCount} devices` : midiStatus}
              </span>
            </div>
          </div>

        </div>

        {/* MIDI Device Selection */}
        {midiDevices.length > 0 && (
          <div className="mt-4 gradient-card rounded-xl p-4 shadow-lg card-hover">
            <h3 className="text-sm font-medium text-gray-700 mb-3">MIDI Devices</h3>
            <div className="grid md:grid-cols-2 gap-4">
              
              {/* Input Devices */}
              <div>
                <label className="block text-xs text-gray-500 mb-2">Input Devices</label>
                <div className="space-y-2">
                  {midiDevices.filter(d => d.type === 'input').map((device) => (
                    <div key={device.id} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="midiInput"
                        value={device.id}
                        checked={selectedInputDevice === device.id}
                        onChange={() => handleMIDIDeviceSelect(device.id, 'input')}
                        className="text-primary"
                        data-testid={`input-midi-input-${device.id}`}
                      />
                      <span className="text-sm text-gray-700">
                        {device.name} {device.manufacturer && `(${device.manufacturer})`}
                      </span>
                    </div>
                  ))}
                  {midiDevices.filter(d => d.type === 'input').length === 0 && (
                    <p className="text-xs text-gray-400">No input devices found</p>
                  )}
                </div>
              </div>

              {/* Output Devices */}
              <div>
                <label className="block text-xs text-gray-500 mb-2">Output Devices</label>
                <div className="space-y-2">
                  {midiDevices.filter(d => d.type === 'output').map((device) => (
                    <div key={device.id} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="midiOutput"
                        value={device.id}
                        checked={selectedOutputDevice === device.id}
                        onChange={() => handleMIDIDeviceSelect(device.id, 'output')}
                        className="text-primary"
                        data-testid={`input-midi-output-${device.id}`}
                      />
                      <span className="text-sm text-gray-700">
                        {device.name} {device.manufacturer && `(${device.manufacturer})`}
                      </span>
                    </div>
                  ))}
                  {midiDevices.filter(d => d.type === 'output').length === 0 && (
                    <p className="text-xs text-gray-400">No output devices found</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Piano Keyboard */}
      <main className="max-w-6xl mx-auto">
        <div className="piano-container rounded-2xl p-6 mb-8">
          
          {/* Keyboard Container */}
          <div className="relative w-full h-64 mx-auto" style={{maxWidth: '1000px'}}>
            
            {/* White Keys Layer */}
            <div className="absolute inset-0 flex">
              {whiteKeys.map((note, index) => {
                const keyboardKey = keyboardMapping[note] || (note === 'C' && index === 7 ? 'i' : '');
                const noteWithOctave = note + (index === 7 ? currentOctave + 1 : currentOctave);
                
                return (
                  <div
                    key={`${note}-${index}`}
                    className="piano-key white-key flex-1 h-full rounded-b-lg relative border-r border-gray-300 last:border-r-0"
                    data-note={noteWithOctave}
                    data-key={keyboardKey}
                    onClick={() => {
                      playNote(note, index === 7 ? currentOctave + 1 : currentOctave);
                      const element = document.querySelector(`[data-note="${noteWithOctave}"]`) as HTMLElement;
                      if (element) pressKey(element);
                    }}
                    onTouchStart={(e) => {
                      e.preventDefault();
                      playNote(note, index === 7 ? currentOctave + 1 : currentOctave);
                      const element = e.currentTarget as HTMLElement;
                      pressKey(element);
                    }}
                    data-testid={`key-${note}-${index}`}
                  >
                    <div className="key-label text-gray-600">{note}</div>
                    {keyboardKey && <div className="keyboard-hint text-gray-400">{keyboardKey.toUpperCase()}</div>}
                  </div>
                );
              })}
            </div>

            {/* Black Keys Layer */}
            <div className="absolute inset-0 flex">
              <div style={{width: '7.14%'}}></div>
              
              {blackKeys.map((blackKey) => {
                const keyboardKey = keyboardMapping[blackKey.note];
                const noteWithOctave = blackKey.note + currentOctave;
                
                return (
                  <div
                    key={blackKey.note}
                    className="piano-key black-key absolute rounded-b-md"
                    style={{
                      width: '4.5%',
                      height: '60%',
                      left: blackKey.left,
                      zIndex: 10
                    }}
                    data-note={noteWithOctave}
                    data-key={keyboardKey}
                    onClick={() => {
                      playNote(blackKey.note);
                      const element = document.querySelector(`[data-note="${noteWithOctave}"]`) as HTMLElement;
                      if (element) pressKey(element);
                    }}
                    onTouchStart={(e) => {
                      e.preventDefault();
                      playNote(blackKey.note);
                      const element = e.currentTarget as HTMLElement;
                      pressKey(element);
                    }}
                    data-testid={`key-${blackKey.note}`}
                  >
                    <div className="key-label text-white">{blackKey.note}</div>
                    <div className="keyboard-hint text-gray-300">{keyboardKey}</div>
                  </div>
                );
              })}
            </div>

          </div>

          {/* Piano Info Panel */}
          <div className="mt-6 bg-black/10 rounded-lg p-4">
            <div className="flex flex-col md:flex-row justify-between items-center gap-4">
              
              {/* Current Note Display */}
              <div className="text-center md:text-left">
                <p className="text-sm text-gray-300 mb-1">Now Playing</p>
                <p className="text-2xl font-bold text-white" data-testid="text-current-note">
                  {currentNote}
                </p>
              </div>

              {/* Keyboard Map Info */}
              <div className="text-center">
                <p className="text-sm text-gray-300 mb-1">Keyboard Shortcuts</p>
                <p className="text-white text-sm">Q-U for white keys • 2,3,5,6,7 for black keys</p>
              </div>

              {/* Audio Status */}
              <div className="text-center md:text-right">
                <p className="text-sm text-gray-300 mb-1">Audio Engine</p>
                <div className="flex items-center gap-2 justify-center md:justify-end">
                  <div 
                    className={`w-3 h-3 rounded-full ${
                      audioStatus.includes('Ready') ? 'bg-green-500 animate-pulse' : 
                      audioStatus.includes('Error') || audioStatus.includes('failed') ? 'bg-red-500' : 'bg-yellow-500'
                    }`}
                    data-testid="status-audio"
                  ></div>
                  <span className="text-white text-sm">{audioStatus}</span>
                </div>
              </div>

            </div>
          </div>

        </div>

        {/* Additional Features */}
        <div className="grid md:grid-cols-2 gap-6">
          
          {/* Chord Helper */}
          <Card className="card-hover gradient-card">
            <CardContent className="p-6">
              <h3 className="text-xl font-semibold mb-4">Chord Helper</h3>
              <div className="space-y-3">
                <Button
                  variant="secondary"
                  className="w-full p-3 text-left justify-start ripple"
                  onClick={() => playChord('C-major')}
                  data-testid="button-chord-c-major"
                >
                  <div>
                    <div className="font-medium">C Major</div>
                    <div className="text-sm text-muted-foreground">C - E - G</div>
                  </div>
                </Button>
                <Button
                  variant="secondary"
                  className="w-full p-3 text-left justify-start ripple"
                  onClick={() => playChord('G-major')}
                  data-testid="button-chord-g-major"
                >
                  <div>
                    <div className="font-medium">G Major</div>
                    <div className="text-sm text-muted-foreground">G - B - D</div>
                  </div>
                </Button>
                <Button
                  variant="secondary"
                  className="w-full p-3 text-left justify-start ripple"
                  onClick={() => playChord('F-major')}
                  data-testid="button-chord-f-major"
                >
                  <div>
                    <div className="font-medium">F Major</div>
                    <div className="text-sm text-muted-foreground">F - A - C</div>
                  </div>
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Recording Panel */}
          <Card className="card-hover gradient-card">
            <CardContent className="p-6">
              <h3 className="text-xl font-semibold mb-4">Recording</h3>
              <div className="space-y-4">
                <div className="flex gap-2">
                  <Button
                    variant={isRecording ? "secondary" : "destructive"}
                    className="flex-1 ripple"
                    onClick={handleRecordingToggle}
                    data-testid="button-record"
                  >
                    {isRecording ? '⏹ Stop' : '● Record'}
                  </Button>
                  <Button
                    variant="default"
                    className="flex-1 ripple"
                    onClick={playRecording}
                    disabled={recordedNotes.length === 0}
                    data-testid="button-play-recording"
                  >
                    ▶ Play
                  </Button>
                </div>
                <div className="text-center">
                  <p className="text-sm text-muted-foreground">
                    Recording: <span data-testid="text-recording-duration">{recordingDuration}</span>
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

        </div>

        {/* Keyboard Reference */}
        <Card className="mt-8 card-hover gradient-card">
          <CardContent className="p-6">
            <h3 className="text-xl font-semibold mb-4">Keyboard Reference</h3>
            <div className="grid md:grid-cols-2 gap-6">
              <div>
                <h4 className="font-medium mb-2">White Keys</h4>
                <div className="grid grid-cols-4 gap-2 text-sm">
                  <div className="bg-accent p-2 rounded text-center">Q → C</div>
                  <div className="bg-accent p-2 rounded text-center">W → D</div>
                  <div className="bg-accent p-2 rounded text-center">E → E</div>
                  <div className="bg-accent p-2 rounded text-center">R → F</div>
                  <div className="bg-accent p-2 rounded text-center">T → G</div>
                  <div className="bg-accent p-2 rounded text-center">Y → A</div>
                  <div className="bg-accent p-2 rounded text-center">U → B</div>
                  <div className="bg-accent p-2 rounded text-center">I → C</div>
                </div>
              </div>
              <div>
                <h4 className="font-medium mb-2">Black Keys</h4>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div className="bg-gray-800 text-white p-2 rounded text-center">2 → C#</div>
                  <div className="bg-gray-800 text-white p-2 rounded text-center">3 → D#</div>
                  <div className="bg-gray-800 text-white p-2 rounded text-center">5 → F#</div>
                  <div className="bg-gray-800 text-white p-2 rounded text-center">6 → G#</div>
                  <div className="bg-gray-800 text-white p-2 rounded text-center">7 → A#</div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

      </main>
    </div>
  );
}
