/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from "react";
import { 
  Mic, 
  Square, 
  Play, 
  Pause, 
  RotateCcw, 
  Download, 
  Sparkles, 
  Music, 
  Volume2, 
  FileAudio, 
  FileText, 
  BookOpen, 
  Settings, 
  Tv, 
  ChevronRight, 
  Plus, 
  Minus, 
  Trash2, 
  AlertTriangle,
  RefreshCw,
  Clock,
  ExternalLink,
  HelpCircle
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";

import { WAVAudioRecorder, RecordingResults } from "./utils/audioRecorder";
import { LRCLine, parseLRC, compileLRC, formatLRCTime } from "./utils/lrcParser";

export default function App() {
  // --- STATE VARIABLES ---
  
  // Audio Devices Setup
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("default");
  
  // Format Config
  const [channels, setChannels] = useState<"mono" | "stereo">("mono");
  const [sampleRate, setSampleRate] = useState<number>(44100);
  
  // Recorder Status
  const [recorder, setRecorder] = useState<WAVAudioRecorder | null>(null);
  const [recordState, setRecordState] = useState<"idle" | "ready" | "recording" | "paused">("idle");
  const [currentTimeCode, setCurrentTimeCode] = useState<number>(0);
  const [peakLevel, setPeakLevel] = useState<number>(0);
  const [maxPeakLevel, setMaxPeakLevel] = useState<number>(0);
  const [clippingObserved, setClippingObserved] = useState<boolean>(false);
  
  // Live Visualizer data
  const [visualizerData, setVisualizerData] = useState<Uint8Array>(new Uint8Array(128));
  
  // Recorded Audio Output
  const [recordingResults, setRecordingResults] = useState<RecordingResults | null>(null);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null);
  const [recordedFilename, setRecordedFilename] = useState<string>("podcast-recording");
  
  // Custom Interactive Audio Player State
  const [playbackState, setPlaybackState] = useState<"idle" | "playing" | "paused">("idle");
  const [playbackTime, setPlaybackTime] = useState<number>(0);
  const [playbackDuration, setPlaybackDuration] = useState<number>(0);
  const [playbackVolume, setPlaybackVolume] = useState<number>(0.8);
  
  // Scripts and Lyrics Management
  const [activeTab, setActiveTab] = useState<"script" | "sync" | "prompter" | "lrc_export">("script");
  const [rawScript, setRawScript] = useState<string>(
    "Welcome to today's podcast voice-over session.\n" +
    "Today, we are exploring high-fidelity audio engineering on the PC.\n" +
    "Using uncompressed linear PCM encoding, we capture pristine audio.\n" +
    "This creates an exact 16-bit WAV file, perfect for editorial mixing.\n" +
    "Then, we encode timestamps cleanly, just like song lyrics.\n" +
    "Let's test both our manual prompter sync and Gemini's AI autopilot."
  );
  
  // LRC synchronized lines state
  const [lrcLines, setLrcLines] = useState<LRCLine[]>([]);
  const [activeManualLineIndex, setActiveManualLineIndex] = useState<number>(0);
  const [isLrcSynced, setIsLrcSynced] = useState<boolean>(false);
  
  // Transcription & Load states
  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  
  // Prompter sizing settings
  const [prompterFontSize, setPrompterFontSize] = useState<number>(24); // in px
  const [prompterSpeed, setPrompterSpeed] = useState<number>(1); // multiplier
  const [isAutoScrollText, setIsAutoScrollText] = useState<boolean>(true);

  // Mic test level (meters active when NOT recording)
  const [testLevelStream, setTestLevelStream] = useState<MediaStream | null>(null);
  const [testPeakLevel, setTestPeakLevel] = useState<number>(0);
  
  // --- REFS ---
  const recordIntervalId = useRef<any>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const recordingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prompterContainerRef = useRef<HTMLDivElement | null>(null);
  const previewAnalyserRef = useRef<AnalyserNode | null>(null);
  const previewAudioContextRef = useRef<AudioContext | null>(null);
  const previewTimerId = useRef<any>(null);

  // --- INITIAL COMPONENT LIFECYCLE ---
  
  useEffect(() => {
    refreshDevices();
    
    // Automatically prepare initial LRC lines from the default rawScript text
    resetLrcFromRaw();
    
    // Listen for keys on manual tap sync when the manual tab is active
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activeTab === "sync" && e.code === "Space") {
        // Prevent page scrolling on space
        e.preventDefault();
        triggerManualStamp();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      stopIntervals();
      stopMicPreview();
    };
  }, [activeTab]);

  // Update list of equipment inputs
  const refreshDevices = async () => {
    try {
      // Trigger temporary permission inquiry so labels populated accurately
      await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {});
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = allDevices.filter(d => d.kind === "audioinput");
      setDevices(audioInputs);
      
      // Select the first device by default
      if (audioInputs.length > 0) {
        const hasDefault = audioInputs.some(d => d.deviceId === "default");
        setSelectedDevice(hasDefault ? "default" : audioInputs[0].deviceId);
      }
    } catch (err) {
      console.warn("Unable to fetch audio input hardware lists:", err);
    }
  };

  // Switch mic input to trigger level checks in real time
  useEffect(() => {
    if (recordState === "idle") {
      startMicPreview(selectedDevice);
    } else {
      stopMicPreview();
    }
  }, [selectedDevice, recordState]);

  // --- LIVE MIC PREVIEW METERS ---
  
  const startMicPreview = async (deviceId: string) => {
    try {
      stopMicPreview();
      
      const constraints: MediaStreamConstraints = {
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      };
      
      if (deviceId && deviceId !== "default") {
        (constraints.audio as MediaTrackConstraints).deviceId = { exact: deviceId };
      }
      
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      setTestLevelStream(stream);

      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtxClass();
      previewAudioContextRef.current = ctx;

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      previewAnalyserRef.current = analyser;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      
      const updateMeter = () => {
        if (!previewAnalyserRef.current) return;
        previewAnalyserRef.current.getByteFrequencyData(dataArray);
        
        // Find peak amplitude in recent slice
        let total = 0;
        for (let i = 0; i < dataArray.length; i++) {
          total += dataArray[i];
        }
        const slicePeak = total / dataArray.length / 255; // simple scale
        setTestPeakLevel(Math.min(1.0, slicePeak * 1.8));

        previewTimerId.current = requestAnimationFrame(updateMeter);
      };
      
      updateMeter();
    } catch (e) {
      console.warn("Continuous microphone active preview not initiated:", e);
    }
  };

  const stopMicPreview = () => {
    if (previewTimerId.current) {
      cancelAnimationFrame(previewTimerId.current);
      previewTimerId.current = null;
    }
    if (testLevelStream) {
      testLevelStream.getTracks().forEach(t => t.stop());
      setTestLevelStream(null);
    }
    if (previewAudioContextRef.current) {
      previewAudioContextRef.current.close().catch(() => {});
      previewAudioContextRef.current = null;
    }
    setTestPeakLevel(0);
  };

  // --- RECORDING CORE ENGINE ACTION ---

  const prepareRecorder = () => {
    stopMicPreview(); // Turn off standard level tests
    
    const rec = new WAVAudioRecorder(
      {
        deviceId: selectedDevice,
        channels: channels,
        sampleRate: sampleRate,
      },
      (peak) => {
        setPeakLevel(peak);
        setMaxPeakLevel(prev => {
          const next = Math.max(prev, peak);
          if (next >= 0.98) {
            setClippingObserved(true);
          }
          return next;
        });
      },
      (freqs) => {
        setVisualizerData(new Uint8Array(freqs));
      }
    );
    
    setRecorder(rec);
    setRecordState("ready");
    setPeakLevel(0);
    setMaxPeakLevel(0);
    setClippingObserved(false);
    setCurrentTimeCode(0);
  };

  const startRecording = async () => {
    try {
      if (!recorder) {
        prepareRecorder();
      }
      
      const activeRecorder = recorder || new WAVAudioRecorder(
        {
          deviceId: selectedDevice,
          channels: channels,
          sampleRate: sampleRate,
        },
        (peak) => {
          setPeakLevel(peak);
          setMaxPeakLevel(prev => {
            const next = Math.max(prev, peak);
            if (next >= 0.98) {
              setClippingObserved(true);
            }
            return next;
          });
        },
        (freqs) => {
          setVisualizerData(new Uint8Array(freqs));
        }
      );
      
      await activeRecorder.start();
      setRecorder(activeRecorder);
      setRecordState("recording");

      let start = Date.now();
      recordIntervalId.current = setInterval(() => {
        setCurrentTimeCode(prev => prev + 0.1);
      }, 100);
      
      // Stop playback if playing
      if (playbackState === "playing") {
        audioPlayerRef.current?.pause();
        setPlaybackState("paused");
      }
    } catch (err: any) {
      alert("Could not access microphone: " + err.message);
      setRecordState("idle");
      startMicPreview(selectedDevice);
    }
  };

  const pauseRecording = () => {
    if (recorder && recordState === "recording") {
      recorder.pause();
      setRecordState("paused");
      if (recordIntervalId.current) {
        clearInterval(recordIntervalId.current);
      }
    }
  };

  const resumeRecording = () => {
    if (recorder && recordState === "paused") {
      recorder.resume();
      setRecordState("recording");
      recordIntervalId.current = setInterval(() => {
        setCurrentTimeCode(prev => prev + 0.1);
      }, 100);
    }
  };

  const stopRecording = () => {
    if (recorder && (recordState === "recording" || recordState === "paused")) {
      if (recordIntervalId.current) {
        clearInterval(recordIntervalId.current);
      }
      
      const results = recorder.stop();
      setRecordingResults(results);
      
      // Revoke past URLs to prevent browser memory leak
      if (recordedAudioUrl) {
        URL.revokeObjectURL(recordedAudioUrl);
      }
      const fileUrl = URL.createObjectURL(results.blob);
      setRecordedAudioUrl(fileUrl);
      
      setRecordState("idle");
      setRecorder(null);
      setPlaybackTime(0);
      setPlaybackDuration(results.duration);
      setPlaybackState("idle");
      
      // Automatically map initial timestamp lines again so we can tap sync
      resetLrcFromRaw();
      
      // Resume background mic previews
      startMicPreview(selectedDevice);
    }
  };

  const stopIntervals = () => {
    if (recordIntervalId.current) {
      clearInterval(recordIntervalId.current);
    }
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
  };

  // Convert raw decimal seconds to readable digits
  const formatSeconds = (rawSecs: number): string => {
    const mins = Math.floor(rawSecs / 60);
    const secs = Math.floor(rawSecs % 60);
    const tenths = Math.floor((rawSecs % 1) * 10);
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${tenths}`;
  };

  // Reset max peak metrics manually
  const resetPeaks = () => {
    setMaxPeakLevel(0);
    setClippingObserved(false);
  };

  // --- RENDERING OSCILLOSCOPE & CANVAS BAR METERS ---

  useEffect(() => {
    if (recordState !== "recording") return;
    
    const canvas = recordingCanvasRef.current;
    if (!canvas) return;
    
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    
    let animationId: number;
    
    const draw = () => {
      const width = canvas.width;
      const height = canvas.height;
      
      ctx.fillStyle = "rgb(15, 23, 42)"; // slate-900 background
      ctx.fillRect(0, 0, width, height);

      // Draw grid lines
      ctx.strokeStyle = "rgba(71, 85, 105, 0.15)"; // slate-600 with low alpha
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x < width; x += 40) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let y = 0; y < height; y += 20) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();

      // Draw waveform based on visualizer frequencies
      const totalBars = visualizerData.length;
      const barWidth = (width / totalBars) * 1.5;
      let x = 0;

      ctx.beginPath();
      ctx.moveTo(0, height / 2);

      for (let i = 0; i < totalBars; i++) {
        const val = visualizerData[i] / 255;
        // Map frequencies to neon blue/green oscillating heights
        const waveHeight = val * (height * 0.7);
        const yOffset = i % 2 === 0 ? waveHeight : -waveHeight;
        
        ctx.quadraticCurveTo(
          x,
          (height / 2) + yOffset,
          x + barWidth,
          height / 2
        );
        x += barWidth;
      }
      
      const gradient = ctx.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, "#f97316"); // orange-500
      gradient.addColorStop(0.5, "#6366f1"); // indigo-500
      gradient.addColorStop(1, "#3b82f6"); // blue-500
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Capture peaks with flashing indicators
      if (peakLevel > 0.9) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.1)"; // red soft glow on clip peaks
        ctx.fillRect(0, 0, width, height);
      }

      animationId = requestAnimationFrame(draw);
    };
    
    draw();
    
    return () => {
      cancelAnimationFrame(animationId);
    };
  }, [recordState, visualizerData, peakLevel]);

  // --- AUDIO PLAYER INTEGRATION ---

  const handlePlayerPlayPause = () => {
    const player = audioPlayerRef.current;
    if (!player) return;

    if (playbackState === "playing") {
      player.pause();
      setPlaybackState("paused");
    } else {
      player.play().catch(e => console.error("Player stream init failure:", e));
      setPlaybackState("playing");
    }
  };

  const handlePlayerTimeUpdate = () => {
    const player = audioPlayerRef.current;
    if (!player) return;
    setPlaybackTime(player.currentTime);
  };

  const handlePlayerLoadedMetadata = () => {
    const player = audioPlayerRef.current;
    if (!player) return;
    setPlaybackDuration(player.duration);
  };

  const handlePlayerSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const targetTime = parseFloat(e.target.value);
    const player = audioPlayerRef.current;
    if (!player) return;
    player.currentTime = targetTime;
    setPlaybackTime(targetTime);
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const vol = parseFloat(e.target.value);
    setPlaybackVolume(vol);
    if (audioPlayerRef.current) {
      audioPlayerRef.current.volume = vol;
    }
  };

  const triggerJumpToTimestamp = (seconds: number) => {
    const player = audioPlayerRef.current;
    if (!player) return;
    player.currentTime = seconds;
    setPlaybackTime(seconds);
    if (playbackState !== "playing") {
      player.play().catch(o => {});
      setPlaybackState("playing");
    }
  };

  // --- SCRIPTS AND LRC WORKBENCH ---

  const resetLrcFromRaw = () => {
    const rawLines = rawScript
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.length > 0);
      
    const initialLrc = rawLines.map((text, idx) => ({
      id: `lrc-${idx + 1}`,
      time: 0,
      text: text,
    }));
    
    setLrcLines(initialLrc);
    setActiveManualLineIndex(0);
    setIsLrcSynced(false);
  };

  // Apply edits in raw text directly
  const handleRawScriptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setRawScript(e.target.value);
  };

  // Auto compile script lines when raw source script completes text updates
  const applyRawToSync = () => {
    resetLrcFromRaw();
    setActiveTab("sync");
  };

  // --- MANUAL LYRIC ENCODING STAMPER ---

  const triggerManualStamp = () => {
    // Determine the baseline current reference time.
    // If they are playing back the WAV to synchronize, use the player context timeline.
    // Otherwise, if they are active recording, use the recorder stopwatch!
    let stampTime = 0;
    if (recordState === "recording" || recordState === "paused") {
      stampTime = currentTimeCode;
    } else if (recordedAudioUrl) {
      // Use active player timeline
      stampTime = playbackTime;
    } else {
      // Idle, not played yet
      stampTime = 0;
    }

    if (activeManualLineIndex < lrcLines.length) {
      setLrcLines(prev => {
        const copy = [...prev];
        copy[activeManualLineIndex] = {
          ...copy[activeManualLineIndex],
          time: stampTime,
        };
        return copy;
      });
      
      const nextIndex = activeManualLineIndex + 1;
      setActiveManualLineIndex(nextIndex);
      
      if (nextIndex >= lrcLines.length) {
        setIsLrcSynced(true);
      }
    }
  };

  const handleUpdateLineTimestamp = (index: number, newTime: number) => {
    setLrcLines(prev => {
      const copy = [...prev];
      copy[index] = {
        ...copy[index],
        time: Math.max(0, newTime),
      };
      // Sort to make sure timeline remains chronological
      return copy.sort((a,b) => a.time - b.time);
    });
  };

  const handleUpdateLineText = (index: number, newText: string) => {
    setLrcLines(prev => {
      const copy = [...prev];
      copy[index] = {
        ...copy[index],
        text: newText,
      };
      return copy;
    });
  };

  const handleDeleteLrcLine = (index: number) => {
    setLrcLines(prev => prev.filter((_, idx) => idx !== index));
  };

  const handleAddBlankLrcLine = () => {
    const referenceTime = playbackTime || currentTimeCode || 0;
    const newLine: LRCLine = {
      id: `lrc-added-${Date.now()}`,
      time: referenceTime,
      text: "New Script Line",
    };
    
    setLrcLines(prev => {
      const next = [...prev, newLine];
      return next.sort((a,b) => a.time - b.time);
    });
  };

  // --- GEMINI AI AUTOPILOT TRANSCRIPTION & LRC ENCODER ---

  const triggerAITranscription = async () => {
    if (!recordingResults || !recordedAudioUrl) {
      alert("Please record some audio first before calling the Gemini AI Autopilot!");
      return;
    }

    setIsTranscribing(true);
    setTranscribeError(null);
    setActiveTab("sync");

    try {
      // Step A: Read our WAV blob and render as a raw base64 string
      const reader = new FileReader();
      
      const getBase64Promise = () => new Promise<string>((resolve, reject) => {
        reader.onloadend = () => {
          const result = reader.result as string;
          // Extract base64 payload from dataURI string
          const base64Data = result.split(",")[1];
          resolve(base64Data);
        };
        reader.onerror = () => reject(new Error("Unable to read audio binary blocks."));
        reader.readAsDataURL(recordingResults.blob);
      });

      const base64Audio = await getBase64Promise();

      // Step B: Post to our Express backend API route
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          audio: base64Audio,
          filename: `${recordedFilename}.wav`,
          modelType: "gemini-3.5-flash", // Use fast, multimodal prompt model
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "The transcription agent failed to process the request.");
      }

      const rawLrc = data.lrc;
      if (!rawLrc) {
        throw new Error("Gemini completed the transcription but returned an empty LRC lyrics set.");
      }

      // Step C: Parse the LRC results using our custom engine
      const compiledLines = parseLRC(rawLrc);
      
      if (compiledLines.length === 0) {
        // If parsed is empty, fall back to writing raw string
        throw new Error("Transcribed format was not in a valid LRC timestamp syntax. Let's see the LRC tab to correct.");
      }

      setLrcLines(compiledLines);
      setIsLrcSynced(true);
      setActiveTab("prompter"); // Go immediately to Teleprompter to preview!
      
    } catch (error: any) {
      console.error("AI Sync Error:", error);
      setTranscribeError(error.message || "An unexpected error occurred during AI Lyric encoding.");
    } finally {
      setIsTranscribing(false);
    }
  };

  // --- TELEPROMPTER AUTO SCROLL MATH ENGINE ---
  
  // Track continuous player timings to scroll lyrics
  const currentActivePrompterLineIndex = lrcLines.findIndex((line, index) => {
    const nextLine = lrcLines[index + 1];
    const playTime = playbackTime;
    
    if (nextLine) {
      return playTime >= line.time && playTime < nextLine.time;
    }
    return playTime >= line.time;
  });

  // Automatically center-scroll active script line in prompter box
  useEffect(() => {
    if (!isAutoScrollText || currentActivePrompterLineIndex === -1) return;
    
    const activeElem = document.getElementById(`prompter-line-${currentActivePrompterLineIndex}`);
    const container = prompterContainerRef.current;
    
    if (activeElem && container) {
      const topPos = activeElem.offsetTop;
      const height = container.clientHeight;
      // Scroll to keep active line centered
      container.scrollTo({
        top: topPos - height / 2 + activeElem.clientHeight / 2,
        behavior: "smooth"
      });
    }
  }, [currentActivePrompterLineIndex, isAutoScrollText]);

  // --- EXPORT & FILES DOWNLOAD WRAPPERS ---

  // Trigger instant local download of WAV file on PC desktop
  const triggerSaveWavToDesktop = () => {
    if (!recordingResults || !recordedAudioUrl) return;
    
    const link = document.createElement("a");
    link.href = recordedAudioUrl;
    link.download = `${recordedFilename.trim() || 'podcast-export'}.wav`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Trigger instant download of compiled synchronized LRC files
  const triggerSaveLrcToDesktop = () => {
    const compiledString = compileLRC(lrcLines);
    const blob = new Blob([compiledString], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement("a");
    link.href = url;
    link.download = `${recordedFilename.trim() || 'podcast-export'}.lrc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    URL.revokeObjectURL(url);
  };

  // --- HELPER METRIC COMPUTATIONS ---
  const bitRate = sampleRate * (channels === "stereo" ? 2 : 1) * 16;
  const sizeEstimatePerSecond = bitRate / 8; // in bytes

  return (
    <div className="min-h-screen bg-[#0a0a0f] text-white font-sans selection:bg-orange-500/30 selection:text-orange-200 relative overflow-hidden">
      
      {/* Background Mesh Gradients */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-[-10%] left-[-5%] w-[500px] h-[500px] bg-indigo-900/30 rounded-full blur-[120px]"></div>
        <div className="absolute bottom-[-10%] right-[-5%] w-[600px] h-[600px] bg-orange-950/20 rounded-full blur-[150px]"></div>
        <div className="absolute top-[20%] right-[10%] w-[400px] h-[400px] bg-blue-900/20 rounded-full blur-[100px]"></div>
      </div>
      
      {/* HEADER SECTION */}
      <header className="border-b border-white/10 bg-white/5 backdrop-blur-md px-6 py-4 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-orange-500/10 border border-orange-500/20 rounded-xl text-orange-500 shadow-lg shadow-orange-500/10">
              <Mic className="w-6 h-6 animate-pulse" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                ScriptSync by EdDev
                <span className="text-[10px] bg-white/10 border border-white/10 font-mono font-normal px-2 py-0.5 rounded tracking-widest text-white/50 uppercase">
                  v2.5 Studio
                </span>
              </h1>
              <p className="text-xs text-white/60 mt-0.5 font-medium">
                High-Fidelity Lossless WAV Recorder & Laser-Prompt Lyric Editor
              </p>
            </div>
          </div>
          
          <div className="flex items-center gap-4 text-xs text-white/60">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg">
              <span className="w-2 h-2 rounded-full bg-green-400"></span>
              <span className="font-mono text-white/70">WAV Output: Ready (PC Drive)</span>
            </div>
            <div className="w-px h-4 bg-white/20 hidden sm:block"></div>
            <div className="hidden sm:flex items-center gap-2">
              <span className="font-mono text-white/40">USER: {process.env.NODE_ENV === "production" ? "PROD" : "DEV_PREVIEW"}</span>
            </div>
          </div>
        </div>
      </header>

      {/* CORE CONTENT LAYOUT */}
      <main className="max-w-7xl mx-auto px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-8 relative z-10">
        
        {/* LEFT COLUMN: THE RECORDING DECK (5 Cols) */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          
          {/* AUDIO INPUT HARDWARE CONTROLLER */}
          <section className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 shadow-xl shadow-black/20">
            <h2 className="text-sm font-semibold text-white/80 tracking-wide uppercase mb-4 flex items-center gap-2">
              <Settings className="w-4 h-4 text-orange-400" />
              1. Hardware & Device Setup
            </h2>
            
            <div className="flex flex-col gap-4">
              {/* PC Input Mic Select */}
              <div>
                <label className="block text-xs font-medium text-white/50 mb-2">
                  Select PC Audio Input Device
                </label>
                <div className="flex gap-2 w-full min-w-0">
                  <select
                    id="audio-input-device-dropdown"
                    value={selectedDevice}
                    onChange={(e) => setSelectedDevice(e.target.value)}
                    disabled={recordState === "recording" || recordState === "paused"}
                    className="flex-1 min-w-0 w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-orange-500/70 transition-all disabled:opacity-50 truncate"
                  >
                    {devices.length === 0 ? (
                      <option value="default" className="bg-[#0a0a0f] text-white">Default System Audio Input (Microphone)</option>
                    ) : (
                      devices.map((device) => (
                        <option key={device.deviceId} value={device.deviceId} className="bg-[#0a0a0f] text-white">
                          {device.label || `Microphone Input Device (${device.deviceId.slice(0, 5)})`}
                        </option>
                      ))
                    )}
                  </select>
                  
                  <button
                    onClick={refreshDevices}
                    title="Refresh device lists"
                    disabled={recordState === "recording" || recordState === "paused"}
                    className="p-2.5 bg-white/10 hover:bg-white/20 border border-white/10 rounded-xl text-white transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Dynamic VU meter for pre-record setup tests */}
              {recordState === "idle" && (
                <div className="bg-black/40 p-3 rounded-xl border border-white/10 flex items-center gap-3">
                  <span className="text-[10px] font-bold font-mono tracking-wider text-white/40 uppercase">
                    MIC TEST LEVEL
                  </span>
                  <div className="flex-1 h-3.5 bg-white/5 rounded-full relative overflow-hidden flex items-center px-1 border border-white/5">
                    <div 
                      className="h-2 rounded-full transition-all duration-75"
                      style={{ 
                        width: `${testPeakLevel * 100}%`,
                        backgroundColor: testPeakLevel > 0.85 ? "#ef4444" : testPeakLevel > 0.6 ? "#f97316" : "#10b981" 
                      }}
                    ></div>
                    <span className="absolute right-2 text-[8px] font-mono font-bold text-white/60">
                      {Math.round(testPeakLevel * 100)}%
                    </span>
                  </div>
                </div>
              )}

              {/* Lossless Formats Picker */}
              <div className="grid grid-cols-2 gap-3 mt-1">
                <div>
                  <label className="block text-xs font-semibold text-white/50 mb-1.5">
                    Audio Channels
                  </label>
                  <div className="grid grid-cols-2 gap-1 bg-black/40 p-1 rounded-lg border border-white/10">
                    <button
                      onClick={() => setChannels("mono")}
                      disabled={recordState === "recording" || recordState === "paused"}
                      className={`py-1 text-xs font-semibold rounded cursor-pointer transition-all ${channels === "mono" ? "bg-orange-500/20 text-orange-400 border border-orange-500/30" : "text-white/60 hover:text-white"}`}
                    >
                      Mono
                    </button>
                    <button
                      onClick={() => setChannels("stereo")}
                      disabled={recordState === "recording" || recordState === "paused"}
                      className={`py-1 text-xs font-semibold rounded cursor-pointer transition-all ${channels === "stereo" ? "bg-orange-500/20 text-orange-400 border border-orange-500/30" : "text-white/60 hover:text-white"}`}
                    >
                      Stereo
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-white/50 mb-1.5">
                    Sample Rate (quality)
                  </label>
                  <select
                    value={sampleRate}
                    onChange={(e) => setSampleRate(parseInt(e.target.value))}
                    disabled={recordState === "recording" || recordState === "paused"}
                    className="w-full bg-black/40 border border-white/10 rounded-lg px-2 py-1 text-xs text-white outline-none focus:border-orange-500/70 disabled:opacity-50"
                  >
                    <option value={44100} className="bg-[#0a0a0f] text-white">44.1 kHz (CD Standard)</option>
                    <option value={48000} className="bg-[#0a0a0f] text-white">48.0 kHz (Studio Voice)</option>
                    <option value={32000} className="bg-[#0a0a0f] text-white">32.0 kHz (Podcasting)</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          {/* MAIN RECORD CONSOLE */}
          <section className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-6 shadow-xl shadow-black/20 flex flex-col items-center relative overflow-hidden">
            
            {/* Visualizer Frame background decoration */}
            <div className="absolute top-3 left-4 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-pulse"></span>
              <span className="text-[10px] font-bold font-mono tracking-wider text-white/50">
                REC DECK
              </span>
            </div>

            {/* Clipping Indicator Alarm */}
            {clippingObserved && (
              <button 
                onClick={resetPeaks}
                className="absolute top-3 right-4 px-2 py-0.5 bg-red-950/80 border border-red-500/30 rounded flex items-center gap-1 text-[9px] font-bold text-red-100 hover:bg-red-900/40 transition-colors cursor-pointer"
                title="Input amplitude exceeded optimal 0.98 thresholds. Click to reset."
              >
                <AlertTriangle className="w-3 h-3" />
                CLIPPED ! (RESET)
              </button>
            )}

            {/* Digital Timer Clock Display */}
            <div className="mt-6 mb-3 text-center">
              <div className="text-5xl font-mono font-light tracking-tighter text-white tabular-nums drop-shadow-[0_4px_12px_rgba(255,255,255,0.05)]">
                {formatSeconds(currentTimeCode)}
              </div>
              <div className="flex justify-center items-center gap-3 mt-1.5 text-[10px] text-white/40 font-bold font-mono uppercase tracking-widest">
                <span className="bg-white/10 px-2 py-0.5 rounded text-white/70">
                  {recordState}
                </span>
                <span>•</span>
                <span>{channels.toUpperCase()}</span>
                <span>•</span>
                <span>{sampleRate / 1000}kHz</span>
                <span>•</span>
                <span>
                  est. {formatFileSize(currentTimeCode * sizeEstimatePerSecond)}
                </span>
              </div>
            </div>

            {/* Interactive Visual Oscilloscope Stage */}
            <div className="w-full h-24 bg-black/40 rounded-xl overflow-hidden border border-white/10 relative mb-6">
              <canvas
                ref={recordingCanvasRef}
                width={360}
                height={96}
                className="w-full h-full block"
              />
              
              {recordState === "idle" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm">
                  <p className="text-xs text-white/40 font-medium">Oscilloscope Stream Offline</p>
                  <p className="text-[10px] text-white/20 mt-1">Start recording to map voice frequency vectors</p>
                </div>
              )}
            </div>

            {/* Live Instant dB/Amplitude Peaks indicator slider */}
            <div className="w-full px-1 mb-8">
              <div className="flex justify-between text-[9px] text-white/30 font-mono font-bold mb-1">
                <span>-60 dB</span>
                <span>-20 dB</span>
                <span>-12 dB</span>
                <span>-6 dB</span>
                <span className={clippingObserved ? "text-orange-400 font-bold animate-pulse" : "text-white/40"}>0 dB (CLIP)</span>
              </div>
              
              <div className="h-2.5 bg-black/40 rounded border border-white/10 overflow-hidden flex items-center relative p-0.5">
                {/* Meter body */}
                <div
                  className="h-1.5 rounded-sm transition-all duration-75"
                  style={{
                    width: `${Math.min(100, peakLevel * 100)}%`,
                    backgroundColor: peakLevel > 0.95 ? "#ef4444" : peakLevel > 0.82 ? "#f97316" : peakLevel > 0.5 ? "#f59e0b" : "#3b82f6",
                  }}
                />
                
                {/* Max historical marker pin */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white/40"
                  style={{ left: `${Math.min(99.5, maxPeakLevel * 100)}%` }}
                />
              </div>
            </div>

            {/* Console Control Keys Group */}
            <div className="flex items-center gap-4">
              
              {/* Reset/Prepare Trigger */}
              {recordState === "idle" && (
                <button
                  onClick={prepareRecorder}
                  className="p-3.5 bg-white/10 hover:bg-white/20 border border-white/10 rounded-full text-white/80 hover:text-white transition-all transform hover:scale-105 cursor-pointer"
                  title="Initialize Studio Deck"
                >
                  <RotateCcw className="w-5 h-5" />
                </button>
              )}

              {/* Pause/Resume buttons */}
              {(recordState === "recording" || recordState === "paused") && (
                <button
                  onClick={recordState === "recording" ? pauseRecording : resumeRecording}
                  className="p-3.5 bg-white/10 hover:bg-white/20 border border-white/10 rounded-full text-white/80 hover:text-white transition-colors cursor-pointer"
                  title={recordState === "recording" ? "Pause session" : "Resume session"}
                >
                  {recordState === "recording" ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 text-orange-400" />}
                </button>
              )}

              {/* Record Large Activation Circle */}
              {recordState === "idle" || recordState === "ready" ? (
                <button
                  onClick={startRecording}
                  className="w-18 h-18 bg-orange-600 hover:bg-orange-500 rounded-full flex items-center justify-center text-white transition-all shadow-lg hover:shadow-orange-600/30 transform hover:scale-105 active:scale-95 cursor-pointer relative"
                  title="Start live mic capture"
                >
                  <div className="w-8 h-8 rounded-full bg-orange-200/20 absolute animate-ping duration-1000"></div>
                  <div className="w-6 h-6 rounded-full bg-slate-950 flex items-center justify-center">
                    <div className="w-3.5 h-3.5 rounded-full bg-orange-500 animate-pulse"></div>
                  </div>
                </button>
              ) : (
                <button
                  onClick={stopRecording}
                  className="w-18 h-18 bg-white hover:bg-white/90 rounded-full flex items-center justify-center text-slate-900 transition-all shadow-lg transform hover:scale-105 active:scale-95 cursor-pointer relative"
                  title="Stop recording & export"
                >
                  <Square className="w-6 h-6 fill-slate-900 text-slate-900" />
                </button>
              )}

              {/* Status helper badge */}
              <div className="text-xs text-white/40 select-none">
                {recordState === "recording" && (
                  <span className="inline-flex items-center gap-1.5 text-orange-400 font-bold animate-pulse">
                    <span className="w-2 h-2 rounded-full bg-orange-500"></span>
                    ON AIR
                  </span>
                )}
                {recordState === "paused" && <span className="text-yellow-500 font-bold font-mono">PAUSED</span>}
                {recordState === "ready" && <span className="text-teal-400 font-bold">ARMED</span>}
                {recordState === "idle" && <span className="text-white/30 font-bold">READY</span>}
              </div>

            </div>

          </section>

          {/* COMPLETED TRACK STAGE & DOWNLOAD */}
          <section className="bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl p-5 shadow-xl shadow-black/20">
            <h2 className="text-sm font-semibold text-white/80 tracking-wide uppercase mb-3.5 flex items-center gap-2">
              <FileAudio className="w-4 h-4 text-orange-400" />
              2. Captured WAV Player & Save
            </h2>

            {recordedAudioUrl && recordingResults ? (
              <div className="flex flex-col gap-4">
                
                {/* Filename textbox */}
                <div>
                  <label className="block text-[10px] font-bold text-white/40 uppercase tracking-widest mb-1">
                    Export Filename suffix
                  </label>
                  <div className="flex rounded-lg border border-white/10 bg-black/40 overflow-hidden text-sm">
                    <input
                      id="export-filename-textbox"
                      type="text"
                      value={recordedFilename}
                      onChange={(e) => setRecordedFilename(e.target.value)}
                      placeholder="podcast-track-v1"
                      className="flex-1 bg-transparent px-3 py-1.5 text-white outline-none"
                    />
                    <span className="bg-white/5 px-3 py-1.5 text-white/40 border-l border-white/10 font-mono text-xs flex items-center">
                      .wav
                    </span>
                  </div>
                </div>

                {/* Track Metadata metrics box */}
                <div className="grid grid-cols-2 gap-2 bg-black/40 p-3 rounded-xl border border-white/10 text-xs text-white/50">
                  <div>
                    <span className="block text-[10px] text-white/40 font-mono">DURATION</span>
                    <strong className="text-white/90 font-mono text-sm">
                      {recordingResults.duration.toFixed(2)} seconds
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-white/40 font-mono">FILE RECONSTRUCTION</span>
                    <strong className="text-white/90 font-mono text-sm leading-none">
                      {formatFileSize(recordingResults.fileSize)}
                    </strong>
                  </div>
                </div>

                {/* Custom Audio Player Controls */}
                <div className="bg-black/40 border border-white/10 rounded-xl p-4 flex flex-col gap-3">
                  
                  {/* HTML5 Audio Node */}
                  <audio
                    ref={audioPlayerRef}
                    src={recordedAudioUrl}
                    onTimeUpdate={handlePlayerTimeUpdate}
                    onLoadedMetadata={handlePlayerLoadedMetadata}
                    onEnded={() => setPlaybackState("idle")}
                    className="hidden"
                  />

                  {/* Scrub Slider progress bar */}
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono text-white/40">
                      {formatSeconds(playbackTime)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={playbackDuration || 0}
                      step={0.01}
                      value={playbackTime}
                      onChange={handlePlayerSeekChange}
                      className="flex-1 h-1 bg-white/20 rounded-lg appearance-none cursor-pointer accent-orange-500 hover:accent-orange-400"
                    />
                    <span className="text-[10px] font-mono text-white/40">
                      {formatSeconds(playbackDuration)}
                    </span>
                  </div>

                  {/* Playback action toggles */}
                  <div className="flex items-center justify-between gap-2 mt-1">
                    
                    <button
                      onClick={handlePlayerPlayPause}
                      className="px-4 py-1.5 bg-white/10 hover:bg-white/20 border border-white/10 rounded-lg text-xs font-semibold text-white flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {playbackState === "playing" ? (
                        <>
                          <Pause className="w-3.5 h-3.5 fill-white/80" />
                          Pause
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5 fill-white/80" />
                          Play WAV
                        </>
                      )}
                    </button>

                    {/* Volume Slider controller */}
                    <div className="flex items-center gap-2 max-w-[120px]">
                      <Volume2 className="w-3.5 h-3.5 text-white/40" />
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.1}
                        value={playbackVolume}
                        onChange={handleVolumeChange}
                        className="w-full h-1 bg-white/20 rounded-lg appearance-none cursor-pointer accent-white hover:accent-white/80"
                        title="Volume"
                      />
                    </div>

                  </div>

                </div>

                {/* PC DOWNLOAD TRIGGER BUTTON */}
                <button
                  id="wav-download-button"
                  onClick={triggerSaveWavToDesktop}
                  className="w-full py-3 bg-orange-600 hover:bg-orange-500 hover:shadow-lg hover:shadow-orange-600/20 active:scale-98 rounded-xl text-sm font-bold text-white transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4 text-white" />
                  Save High-Quality WAV to PC
                </button>

              </div>
            ) : (
              <div className="bg-black/20 border border-dashed border-white/10 rounded-xl p-8 text-center text-white/40 xs:px-4">
                <FileAudio className="w-8 h-8 text-white/25 mx-auto mb-2" />
                <p className="text-xs font-medium">No recorded WAV files saved yet.</p>
                <p className="text-[10px] text-white/25 mt-1">Record and stop your vocal track above to compile high-quality output.</p>
              </div>
            )}
          </section>

        </div>

        {/* RIGHT COLUMN: LYRIC GENERATOR WORKSPACE (7 Cols) */}
        <div className="lg:col-span-7 flex flex-col bg-white/5 backdrop-blur-xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl shadow-black/40">
          
          {/* WORKSPACE NAVIGATION TABS */}
          <div className="flex border-b border-white/10 bg-white/5 p-1.5 gap-1.5">
            <button
              onClick={() => setActiveTab("script")}
              className={`flex-1 px-3 py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
                activeTab === "script" 
                  ? "bg-white/10 text-white shadow-md border-b-2 border-orange-500" 
                  : "text-white/45 hover:text-white"
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-orange-400" />
              1. Raw Script Box
            </button>
            <button
              onClick={() => setActiveTab("sync")}
              className={`flex-1 px-3 py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
                activeTab === "sync" 
                  ? "bg-white/10 text-white shadow-md border-b-2 border-orange-500" 
                  : "text-white/45 hover:text-white"
              }`}
            >
              <Music className="w-3.5 h-3.5 text-orange-400" />
              2. Sync Lyric times
            </button>
            <button
              onClick={() => setActiveTab("prompter")}
              className={`flex-1 px-3 py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
                activeTab === "prompter" 
                  ? "bg-white/10 text-white shadow-md border-b-2 border-orange-500" 
                  : "text-white/45 hover:text-white"
              }`}
            >
              <Tv className="w-3.5 h-3.5 text-orange-400" />
              3. Teleprompter view
            </button>
            <button
              onClick={() => setActiveTab("lrc_export")}
              className={`flex-1 px-3 py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
                activeTab === "lrc_export" 
                  ? "bg-white/10 text-white shadow-md border-b-2 border-orange-500" 
                  : "text-white/45 hover:text-white"
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-orange-400" />
              4. Complete LRC / Copy
            </button>
          </div>

          {/* TAB CONTENTS PANELS */}
          <div className="p-6 flex-1 flex flex-col min-h-[460px]">
            
            {/* TAB 1: RAW SOURCE SCRIPT BOX */}
            {activeTab === "script" && (
              <div className="flex-1 flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-md font-bold text-white">Paste raw voice-over text</h3>
                    <p className="text-xs text-white/40 mt-0.5">
                      Input your transcript document first here. Each paragraph line will be compiled as an LRC subtitle.
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setRawScript("");
                      setLrcLines([]);
                    }}
                    className="p-1 text-xs text-white/40 hover:text-red-400 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                </div>

                <div className="flex-1 relative">
                  <textarea
                    id="raw-script-textarea"
                    value={rawScript}
                    onChange={handleRawScriptChange}
                    placeholder="Write or copy-paste your podcast narration lines here. Separate each sentence using page breaks (Enter key)."
                    className="w-full h-72 bg-black/40 border border-white/10 rounded-2xl p-4 text-sm text-white leading-relaxed outline-none focus:border-orange-500/50 resize-none font-sans"
                  />
                </div>

                <div className="flex justify-end mt-2">
                  <button
                    id="apply-raw-script-button"
                    onClick={applyRawToSync}
                    className="px-6 py-2.5 bg-orange-600 hover:bg-orange-500 active:scale-98 text-white rounded-xl text-sm font-bold transition-all flex items-center gap-2 cursor-pointer"
                  >
                    Compile to sync track
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: INTERACTIVE SYNC WORKBENCH (TAPPER & AI) */}
            {activeTab === "sync" && (
              <div className="flex-1 flex flex-col gap-5">
                
                {/* AI & MANUAL SELECTOR BANNER */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  
                  {/* Option A: Gemini AI Autopilot */}
                  <div className="bg-gradient-to-br from-orange-950/20 to-black/40 border border-white/10 rounded-2xl p-4 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-orange-400 animate-pulse" />
                        <h4 className="text-xs font-bold tracking-wider text-orange-200 uppercase">
                          AI Sync (Autopilot)
                        </h4>
                      </div>
                      <p className="text-[11px] text-white/40 mt-1 pb-3">
                        Have Gemini automatically analyze your raw voice recording blocks, extract words, and generate full LRC lyric timelines.
                      </p>
                    </div>
                    
                    <button
                      id="ai-transcribe-button"
                      onClick={triggerAITranscription}
                      disabled={!recordedAudioUrl || isTranscribing}
                      className="w-full py-2 bg-orange-600 hover:bg-orange-500 disabled:bg-white/5 disabled:text-white/30 text-xs font-bold text-white rounded-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isTranscribing ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          AI transcribing audio...
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5" />
                          Run Gemini AI Lyrics Encoder
                        </>
                      )}
                    </button>
                  </div>

                  {/* Option B: Manual Lyric Tapper */}
                  <div className="bg-black/40 border border-white/10 rounded-2xl p-4 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-orange-400" />
                        <h4 className="text-xs font-bold tracking-wider text-white/70 uppercase">
                          Manual Sync Tapper
                        </h4>
                      </div>
                      <p className="text-[11px] text-white/40 mt-1 pb-3">
                        Play back your audio (or record) and simply press key to stamp timings whenever a vocal phrase begins.
                      </p>
                    </div>

                    <button
                      id="manual-sync-help-btn"
                      onClick={triggerManualStamp}
                      disabled={activeManualLineIndex >= lrcLines.length}
                      className="w-full py-2 bg-white/10 hover:bg-white/20 border border-white/10 text-xs font-bold text-orange-400 rounded-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      TAP timing marker
                    </button>
                  </div>

                </div>

                {/* ERROR CONSOLE */}
                {transcribeError && (
                  <div className="p-3.5 bg-red-950/50 border border-red-500/30 rounded-xl text-xs text-red-300 flex items-start gap-2 animate-shake">
                    <AlertTriangle className="w-4 h-4 mt-0.5 text-red-400 flex-shrink-0" />
                    <div>
                      <strong className="font-semibold block">AI Sync Encoder encountered a limit:</strong>
                      <span className="text-[11px] opacity-90">{transcribeError}</span>
                      <p className="mt-1.5 opacity-75">Tip: Double check processing formats and secrets or try Manual Stamper mode below.</p>
                    </div>
                  </div>
                )}

                {/* ACTIVE MANUALLY SELECTED SYNC STAMP BAR */}
                {activeManualLineIndex < lrcLines.length ? (
                  <div className="bg-orange-950/40 border border-orange-500/30 p-4 rounded-xl flex items-center justify-between gap-3 shadow-md shadow-orange-500/5 animate-pulse">
                    <div className="flex-1">
                      <span className="text-[9px] font-bold text-orange-400 uppercase tracking-widest block">
                        UPCOMING MARKER (Line {activeManualLineIndex + 1} of {lrcLines.length})
                      </span>
                      <p className="text-sm font-semibold text-white mt-1">
                        "{lrcLines[activeManualLineIndex]?.text}"
                      </p>
                    </div>
                    
                    <button
                      id="manual-space-stamp-btn"
                      onClick={triggerManualStamp}
                      className="px-4 py-2.5 bg-orange-600 hover:bg-orange-500 text-white font-extrabold text-xs rounded-lg shadow uppercase tracking-wide flex items-center gap-1.5 animate-bounce duration-1000 cursor-pointer"
                    >
                      STAMP KEY
                      <kbd className="bg-black/20 border border-white/15 px-1 py-0.5 rounded text-[10px] text-white/50">Space</kbd>
                    </button>
                  </div>
                ) : (
                  <div className="bg-black/40 p-4 rounded-xl border border-emerald-500/20 text-center text-xs">
                    <span className="text-emerald-400 font-bold block mb-1">✓ TIMING LOGS STAMPING COMPLETED</span>
                    <p className="text-white/60">All script sentences have received timestamps! Switch to Teleprompter View or export files.</p>
                    <button
                      onClick={() => {
                        setActiveManualLineIndex(0);
                        setIsLrcSynced(false);
                      }}
                      className="mt-2.5 text-white/40 hover:text-white text-[10px] font-bold underline cursor-pointer"
                    >
                      Reset and start manual timing sync again
                    </button>
                  </div>
                )}

                {/* SYNC TIMES CHRONO-TABLE */}
                <div className="flex-1 flex flex-col">
                  <div className="flex justify-between items-center text-xs font-bold text-white/40 uppercase tracking-wider px-2 pb-2 border-b border-white/10">
                    <span>TIMELINE SCRIPT</span>
                    <span>TIMINGS (s)</span>
                  </div>
                  
                  <div className="flex-1 max-h-56 overflow-y-auto divide-y divide-white/5 font-mono text-xs pr-2">
                    {lrcLines.length === 0 ? (
                      <p className="p-4 text-center text-white/30 font-sans italic">
                        Empty sync lines. Please go back to the Raw Script tab to write transcripts first.
                      </p>
                    ) : (
                      lrcLines.map((line, idx) => (
                        <div
                          key={line.id}
                          className={`py-2 px-2 flex items-center justify-between gap-4 group transition-colors ${
                            idx === activeManualLineIndex ? "bg-white/5 border-l-2 border-orange-500" : ""
                          }`}
                        >
                          <div className="flex-1 flex items-center gap-2">
                            <span className="text-white/20 font-bold text-[10px] select-none w-6">
                              {idx + 1}
                            </span>
                            <input
                              type="text"
                              value={line.text}
                              onChange={(e) => handleUpdateLineText(idx, e.target.value)}
                              className="bg-transparent border-b border-transparent focus:border-white/10 outline-none text-white select-all font-sans text-xs w-full"
                            />
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              step={0.1}
                              value={line.time.toFixed(2)}
                              onChange={(e) => handleUpdateLineTimestamp(idx, parseFloat(e.target.value) || 0)}
                              className="w-16 bg-black/40 border border-white/10 rounded px-1.5 py-0.5 text-center text-orange-400 font-bold font-mono text-xs"
                            />
                            
                            <button
                              onClick={() => triggerJumpToTimestamp(line.time)}
                              disabled={!recordedAudioUrl}
                              className="p-1 text-white/40 hover:text-white disabled:opacity-30 cursor-pointer"
                              title="Sync click to jump player to time"
                            >
                              <Play className="w-3 h-3 fill-current" />
                            </button>

                            <button
                              onClick={() => handleDeleteLrcLine(idx)}
                              className="p-1 opacity-0 group-hover:opacity-100 text-white/30 hover:text-red-400 transition-opacity cursor-pointer"
                              title="Delete subtitle block"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  
                  <button
                    onClick={handleAddBlankLrcLine}
                    className="w-full mt-2 py-1.5 bg-black/40 hover:bg-white/5 border border-white/10 rounded-lg text-[10px] text-white/50 hover:text-white flex items-center justify-center gap-1 cursor-pointer font-bold uppercase transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add blank script line block
                  </button>
                </div>

              </div>
            )}

            {/* TAB 3: TELEPROMPTER VIEW PANEL */}
            {activeTab === "prompter" && (
              <div className="flex-1 flex flex-col gap-4">
                
                {/* Visual Options Control Bar */}
                <div className="bg-black/40 border border-white/10 p-3.5 rounded-2xl flex items-center justify-between gap-4 text-xs font-medium text-white/60">
                  <div className="flex items-center gap-4">
                    
                    {/* Font sizes */}
                    <div className="flex items-center gap-1.5">
                      <span>Font Size:</span>
                      <button
                        onClick={() => setPrompterFontSize(prev => Math.max(16, prev - 4))}
                        className="p-1 bg-white/10 hover:bg-white/20 border border-white/10 text-white rounded cursor-pointer"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="font-bold text-white px-1">{prompterFontSize}px</span>
                      <button
                        onClick={() => setPrompterFontSize(prev => Math.min(48, prev + 4))}
                        className="p-1 bg-white/10 hover:bg-white/20 border border-white/10 text-white rounded cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Auto scroll filter */}
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isAutoScrollText}
                        onChange={(e) => setIsAutoScrollText(e.target.checked)}
                        className="rounded border-white/10 text-orange-500 focus:ring-0 w-3.5 h-3.5 cursor-pointer bg-black/40"
                      />
                      <span>Smart Autoscroll</span>
                    </label>

                  </div>

                  <div className="text-[10px] font-bold text-white/30 uppercase font-mono">
                    ACTIVE SCENE
                  </div>
                </div>

                {/* TELEPROMPTER PLAYBACK FRAME */}
                <div
                  ref={prompterContainerRef}
                  className="flex-1 h-72 bg-black/40 border border-white/10 rounded-2xl p-6 overflow-y-auto flex flex-col gap-5 relative scroll-smooth cursor-grab group"
                  id="prompter-timeline-frame"
                >
                  {lrcLines.length === 0 ? (
                    <div className="m-auto text-center p-8">
                      <Tv className="w-10 h-10 text-white/20 mx-auto mb-2" />
                      <p className="text-xs text-white/40">Prompter lines are not synchronized.</p>
                      <p className="text-[10px] text-white/20 mt-1">Sticker sync timer tags in "2. Sync Lyric times" first.</p>
                    </div>
                  ) : (
                    // Render scrolling lines
                    lrcLines.map((line, index) => {
                      const isActive = index === currentActivePrompterLineIndex;
                      const isPast = index < currentActivePrompterLineIndex;
                      
                      return (
                        <div
                          id={`prompter-line-${index}`}
                          key={line.id}
                          onClick={() => triggerJumpToTimestamp(line.time)}
                          className={`py-3.5 px-4 rounded-xl text-center transition-all cursor-pointer border ${
                            isActive
                              ? "bg-gradient-to-r from-orange-500/10 via-orange-600/5 to-transparent border-orange-500/30 font-bold scale-[1.02] shadow shadow-orange-500/5 text-orange-300"
                              : isPast
                              ? "border-transparent text-white/30 text-opacity-100 relative"
                              : "border-transparent text-white/65 hover:text-white"
                          }`}
                          style={{ fontSize: `${prompterFontSize}px`, lineHeight: "1.5" }}
                        >
                          {/* Anchor timestamp badge */}
                          <span className="absolute left-3 top-1 text-[9px] font-mono font-medium text-white/30 bg-black/40 px-1 rounded">
                            {formatLRCTime(line.time)}
                          </span>

                          <span>
                            {line.text}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="text-center text-[10.5px] text-white/40 font-bold font-mono uppercase bg-black/20 py-2 border border-dashed border-white/10 rounded-xl">
                  💡 Tip: Click any transcription phrase above to immediately scrub active WAV timeline audio.
                </div>

              </div>
            )}

            {/* TAB 4: COMPLETE COMPLED LRC COPIER / DOWNLOAD */}
            {activeTab === "lrc_export" && (
              <div className="flex-1 flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-white/85 uppercase tracking-widest">
                      Compiled Synchronized .LRC Lyrics
                    </h3>
                    <p className="text-xs text-white/40">
                      Standard metadata layout. Human-readable text format, universally compatible with LRC players.
                    </p>
                  </div>
                  
                  {/* Share button */}
                  <button
                    onClick={() => {
                      const compiled = compileLRC(lrcLines);
                      navigator.clipboard.writeText(compiled);
                      alert("Successfully copied synchronized lyric file code to clipboard!");
                    }}
                    className="px-3 py-1.5 bg-white/10 hover:bg-white/20 rounded-xl text-xs text-white/80 transition-colors flex items-center gap-1 border border-white/10 cursor-pointer"
                  >
                    Copy code
                  </button>
                </div>

                <div className="flex-1">
                  <textarea
                    id="lrc-finalized-textarea"
                    value={compileLRC(lrcLines)}
                    onChange={(e) => {
                      const parsed = parseLRC(e.target.value);
                      setLrcLines(parsed);
                    }}
                    className="w-full h-64 bg-black/40 border border-white/10 rounded-2xl p-4 font-mono text-xs text-orange-400 select-all outline-none focus:border-orange-500/50 resize-none"
                    placeholder="Enter raw LRC lyric text blocks here e.g. [00:14.33] Transcript text"
                  />
                </div>

                <button
                  id="lrc-download-button"
                  onClick={triggerSaveLrcToDesktop}
                  className="w-full py-3 mt-2 bg-orange-600 hover:bg-orange-500 active:scale-98 rounded-xl text-sm font-bold text-white transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4 text-white" />
                  Save Synced LRC lyrics to PC Desktop
                </button>
              </div>
            )}

          </div>

        </div>

      </main>

      {/* FOOTER METADATA INFO BLOCK */}
      <footer className="mt-12 border-t border-white/10 bg-black/40 py-8 px-6 text-xs text-white/40 text-center">
        <div className="max-w-7xl mx-auto flex flex-col items-center gap-3">
          <p className="font-semibold text-white/50 flex items-center gap-1">
            <span>Hertz & Lines</span> • <span>Lossless Audio Transcription Workshop</span>
          </p>
          <p className="max-w-xl leading-relaxed text-white/30 font-medium">
            WAV records are compiled on-device as strict 16-bit PCM Linear buffers.
            LRC (Lyrics Format) files support standard subtitle frames of 50-100 millisecond margins.
            API integration operates inside safe server-side Docker parameters.
          </p>
          <div className="mt-2 flex items-center justify-center gap-6">
            <span className="font-mono text-white/30 text-[10px]">TIME RECORDED: {new Date().toLocaleDateString()}</span>
            <span className="font-mono text-white/30 text-[10px]">HOST: CLOUD_RUN</span>
          </div>
        </div>
      </footer>

    </div>
  );
}
