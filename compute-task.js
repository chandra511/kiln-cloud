'use strict';

const MAX_LIMIT = 8_000_000;
const MAX_RANGE_END = 1_000_000_000_000;
const MAX_RANGE_SPAN = 1_000_000_000;
const SEGMENT_ODDS = 1 << 19;

function countPrimes(limit) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_LIMIT) {
    throw new RangeError('The prime count limit must be a whole number from 0 to 8,000,000.');
  }
  if (limit < 2) return 0;

  // Each array position represents one odd number, keeping the largest task under 4 MiB.
  const composite = new Uint8Array(Math.ceil(limit / 2));
  for (let prime = 3; prime * prime <= limit; prime += 2) {
    if (composite[prime >> 1]) continue;
    for (let multiple = prime * prime; multiple <= limit; multiple += prime * 2) composite[multiple >> 1] = 1;
  }

  let count = 1;
  for (let odd = 3; odd <= limit; odd += 2) {
    if (!composite[odd >> 1]) count++;
  }
  return count;
}

// Odd base primes up to and including the given bound.
function oddPrimesThrough(bound) {
  const composite = new Uint8Array(bound + 1);
  const primes = [];
  for (let value = 3; value <= bound; value += 2) {
    if (composite[value]) continue;
    primes.push(value);
    for (let multiple = value * value; multiple <= bound; multiple += value * 2) composite[multiple] = 1;
  }
  return primes;
}

// Counts primes in the inclusive range with a segmented odd-only sieve. Memory stays near 1 MiB
// for any range, so phones and laptops can take large chunks.
function countPrimesInRange(start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > MAX_RANGE_END ||
      end - start + 1 > MAX_RANGE_SPAN) {
    throw new RangeError('The prime range must be whole numbers from 0 to 1,000,000,000,000 spanning at most 1,000,000,000 values.');
  }
  if (end < 2) return 0;
  let count = start <= 2 ? 1 : 0;
  let low = Math.max(start, 3);
  if (low % 2 === 0) low += 1;
  if (low > end) return count;

  const basePrimes = oddPrimesThrough(Math.floor(Math.sqrt(end)));
  const segment = new Uint8Array(SEGMENT_ODDS);
  for (let first = low; first <= end; first += SEGMENT_ODDS * 2) {
    const last = Math.min(end, first + (SEGMENT_ODDS - 1) * 2);
    const size = Math.floor((last - first) / 2) + 1;
    segment.fill(0, 0, size);
    for (const prime of basePrimes) {
      const square = prime * prime;
      if (square > last) break;
      let multiple = square >= first ? square : Math.ceil(first / prime) * prime;
      if (multiple % 2 === 0) multiple += prime;
      for (let index = (multiple - first) / 2; index < size; index += prime) segment[index] = 1;
    }
    for (let index = 0; index < size; index++) {
      if (!segment[index]) count++;
    }
  }
  return count;
}

function runTask(task) {
  if (task?.kind === 'prime-range') return countPrimesInRange(task.start, task.end);
  if (task?.kind === undefined || task?.kind === 'prime-count') return countPrimes(task?.limit);
  throw new RangeError('This worker does not support the requested task.');
}

if (typeof module === 'object' && module.exports) {
  module.exports = { countPrimes, countPrimesInRange, runTask, MAX_LIMIT, MAX_RANGE_END, MAX_RANGE_SPAN };
} else if (typeof self !== 'undefined' && typeof self.importScripts === 'function') {
  self.addEventListener('message', event => {
    try {
      const started = performance.now();
      const primeCount = runTask(event.data);
      self.postMessage({ primeCount, elapsedMs: Math.max(1, Math.round(performance.now() - started)) });
    } catch {
      self.postMessage({ error: 'The device could not finish this prime count.' });
    }
  }, { once: true });
}
