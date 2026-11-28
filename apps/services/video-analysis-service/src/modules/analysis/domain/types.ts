/** A transcript segment. `start`/`end` are seconds; absolute (video timeline) unless stated otherwise. */
export interface Segment {
  text: string;
  start: number;
  end: number;
}

export interface AnalyzedLine {
  start: number;
  end: number;
  original: string;
  improved: string;
  hasError: boolean;
  explanation: string;
}

export interface CommitInput {
  videoId: string;
  userId: string;
  workerId: string;
  chunkIndex: number;
  startTime: number;
  newEndTime: number;
  tailContext: string;
  s3Key: string;
  sizeBytes: number;
  segmentCount: number;
  isLast: boolean;
}
