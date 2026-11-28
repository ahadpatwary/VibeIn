import mongoose, { Schema, Document } from 'mongoose';

export interface IVideo extends Document {
   user: mongoose.Types.ObjectId;
   duration: number; // Stored in seconds (Max: 25 mins = 1500s)
   uploadDate: string; // Format: 'YYYY-MM-DD' (UTC-based)
   createdAt: Date;
   updatedAt: Date;
}

const videoSchema = new Schema<IVideo>(
   {
      user: {
         type: Schema.Types.ObjectId,
         ref: 'User',
         required: true,
         index: true,
      },
      duration: {
         type: Number,
         required: true,
         min: [1, 'Video duration must be at least 1 second.'],
         max: [1500, 'Video duration cannot exceed 25 minutes (1500 seconds).'],
      },
      uploadDate: {
         type: String,
         required: true,
         // Automatically generated as 'YYYY-MM-DD' if not provided
         default: () => new Date().toISOString().split('T')[0],
      },
   },
   {
      timestamps: true, // Adds createdAt and updatedAt automatically
   },
);

// 🔑 CRITICAL: Compound Unique Index enforces the "1 video per day per user" rule at the DB level.
// Even under high concurrency/race conditions, MongoDB will reject duplicates.
videoSchema.index({ user: 1, uploadDate: 1 }, { unique: true });

export const Video = mongoose.model<IVideo>('Video', videoSchema);
