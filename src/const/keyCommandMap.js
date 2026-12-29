const keyCommandMap = [
  { key: '←', command: 'left', keyCode: 'ArrowLeft' },
  { key: '→', command: 'right', keyCode: 'ArrowRight' },
  { key: '↑', command: 'volumeUp', keyCode: 'ArrowUp' },
  { key: '↓', command: 'volumeDown', keyCode: 'ArrowDown' },
  { key: 'Enter', command: 'ok', keyCode: 'Enter' },
  { key: 'B', command: 'nextBand', keyCode: 'KeyB' },
  { key: 'N', command: 'previousBand', keyCode: 'KeyN' },
  { key: 'M', command: 'nextMode', keyCode: 'KeyM' },
  { key: 'V', command: 'previousMode', keyCode: 'KeyV' },
  { key: 'S', command: 'nextStep', keyCode: 'KeyS' },
  { key: 'A', command: 'previousStep', keyCode: 'KeyA' },
  { key: 'W', command: 'nextBandwidth', keyCode: 'KeyW' },
  { key: 'Q', command: 'previousBandwidth', keyCode: 'KeyQ' },
  { key: 'G', command: 'agcUp', keyCode: 'KeyG' },
  { key: 'F', command: 'agcDown', keyCode: 'KeyF' },
  { key: 'L', command: 'backlightUp', keyCode: 'KeyL' },
  { key: 'K', command: 'backlightDown', keyCode: 'KeyK' },
  { key: 'I', command: 'calibrationUp', keyCode: 'KeyI' },
  { key: 'U', command: 'calibrationDown', keyCode: 'KeyU' },
  { key: 'O', command: 'sleepOn', keyCode: 'KeyO' },
  { key: 'P', command: 'sleepOff', keyCode: 'KeyP' },
  { key: 'T', command: 'toggleLog', keyCode: 'KeyT' },
  { key: 'C', command: 'screenshot', keyCode: 'KeyC' },
  { key: 'H', command: 'logEntry', keyCode: 'KeyH' }
];

export default keyCommandMap;
