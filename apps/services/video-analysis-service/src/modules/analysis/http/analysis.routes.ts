import { Router } from 'express';
import { z } from 'zod';
import { JobRepository } from '../repositories/JobRepository';

const ParamsSchema = z.object({ videoId: z.string().min(1).max(200) });

export function buildAnalysisRouter(jobs: JobRepository): Router {
  const router = Router();

  router.get('/:videoId', async (req, res) => {
    const { videoId } = ParamsSchema.parse(req.params);
    const job = await jobs.findByVideoId(videoId);
    if (!job) return void res.status(404).json({ error: 'NOT_FOUND' });
    const progress =
      job.durationSec && job.durationSec > 0
        ? Math.min(100, Math.round((job.lastProcessedEndTime / job.durationSec) * 1000) / 10)
        : null;
    res.json({
      videoId: job.videoId,
      status: job.status,
      progressPercent: job.status === 'COMPLETED' ? 100 : progress,
      lastProcessedChunkIndex: job.lastProcessedChunkIndex,
      lastProcessedEndTime: job.lastProcessedEndTime,
      durationSec: job.durationSec,
      failureCount: job.failureCount,
      updatedAt: job.updatedAt,
    });
  });

  /** Pointers to the per-chunk gzip JSON files, in order. */
  router.get('/:videoId/chunks', async (req, res) => {
    const { videoId } = ParamsSchema.parse(req.params);
    const chunks = await jobs.listChunks(videoId);
    res.json({
      videoId,
      chunks: chunks.map((c) => ({
        chunkIndex: c.chunkIndex,
        startTime: c.startTime,
        endTime: c.endTime,
        s3Key: c.s3Key,
        segmentCount: c.segmentCount,
      })),
    });
  });

  return router;
}
