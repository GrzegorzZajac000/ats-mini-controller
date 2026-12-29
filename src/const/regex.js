const regex = {
  // Any band name: forks add bands of their own (RESONIK PL+ "CB-PL").
  memorySlot: /^#([0-9]{2,2}),([^,]{1,12}),([0-9]*),(FM|AM|LSB|USB|CW)(?:,([\x20-\x7e]*))?$/m,
  serialLog: /^(\d+),(\d+),(-?\d+),(-?\d+),([^,]+),(FM|AM|LSB|USB|CW),([^,]+),([^,]+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+\.?\d*),(\d+)$/m
};

export default regex;
