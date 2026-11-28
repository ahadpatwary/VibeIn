import { Schema, model, Document, Model } from 'mongoose';

export const UPLOAD_STATUSES = [
   'INITIATING',
   'UPLOADING',
   'UPLOADED',
   'DELETED', //USER DELETE THE SESSION
   'ABORTED', //USER ABORT THE SESSION
   'FAILED'
] as const;

export const AI_ANALYSIS_STATUSES = [
   'PENDING',
   'PROCESSING', 
   'COMPLETED', 
   'FAILED'
] as const;

export type AiAnalysisStatus = (typeof AI_ANALYSIS_STATUSES)[number];

export type UploadStatus = (typeof UPLOAD_STATUSES)[number];

export interface IUploadSession {
   userId: string;
   objectKey: string;
   s3UploadId: string | null;
   fileName: string;
   contentType: string;
   fileSize: number;
   partSize: number;
   expectedPartCount: number;
   status: UploadStatus;
   aiAnalysisStatus: AiAnalysisStatus;
   idempotencyKey: string;
   reservedBytes: number;
   expiresAt: Date;
   completedAt?: Date | null;
   failureReason?: string | null;
}

export interface IUploadSessionDocument extends IUploadSession, Document {
   createdAt: Date;
   updatedAt: Date;
}

const UploadSessionSchema = new Schema<IUploadSessionDocument>(
   {
      userId: {
         type: String,
         required: true,
         index: true,
      },
      objectKey: {
         type: String,
         required: true,
         unique: true,
      },
      s3UploadId: {
         type: String,
         default: null,
      },
      fileName: {
         type: String,
         required: true,
      },
      contentType: {
         type: String,
         required: true,
      },
      fileSize: {
         type: Number,
         required: true,
      },
      partSize: {
         type: Number,
         required: true,
      },
      expectedPartCount: {
         type: Number,
         required: true,
      },
      status: {
         type: String,
         enum: UPLOAD_STATUSES,
         default: 'INITIATING',
         index: true,
      },
      aiAnalysisStatus: {
         type: String,
         enum: AI_ANALYSIS_STATUSES,
         default: AI_ANALYSIS_STATUSES[0],
      },
      idempotencyKey: {
         type: String,
         required: true,
         unique: true,
      },
      reservedBytes: {
         type: Number,
         required: true,
      },
      expiresAt: {
         type: Date,
         required: true,
      },
      completedAt: {
         type: Date,
         default: null,
      },
      failureReason: {
         type: String,
         default: null,
      },
   },
   {
      timestamps: true,
      versionKey: false,
   },
);

// ওয়ার্কারের কুয়েরি ফাস্ট করার জন্য কম্পোজিট ইনডেক্স
UploadSessionSchema.index({ status: 1, createdAt: 1 });

export const UploadSessionModel: Model<IUploadSessionDocument> = model<IUploadSessionDocument>(
   'UploadSession',
   UploadSessionSchema,
);
