import mongoose from 'mongoose';
import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import mammoth from 'mammoth';
import pdfParse from 'pdf-parse';
import { config } from '../config/env';
import { documents } from '../data/store';
import { authMiddleware } from '../middleware/authMiddleware';
import { DocumentModel } from '../models/document.model';
import { DocumentChunkModel } from '../models/documentChunk.model';
import { answerFromDocuments } from '../services/ai.service';
import { GeminiService } from '../services/gemini.service';
import { RagService, RagServiceError } from '../services/rag.service';
import type { AuthenticatedRequest } from '../types';

const router = Router();
const supportedExtensions = new Set(['.txt', '.md', '.csv', '.pdf', '.docx']);
const comprehensiveDocumentRequest =
  /\b(?:entire|whole|complete|full)\s+(?:(?:uploaded|source)\s+)?(?:document|file|content)\b|\b(?:document|file|content)\b.{0,60}\b(?:entire|whole|complete|full|all\s+details|start\s+to\s+(?:finish|end)|beginning\s+to\s+end|from\s+(?:the\s+)?(?:beginning|start))\b|\b(?:summari[sz]e|overview|all\s+details|everything)\b.{0,60}\b(?:document|file|uploaded)\b|\b(?:all|every)\s+(?:the\s+)?(?:details|sections|content)\s+(?:of|from)\s+(?:the\s+)?(?:document|file)\b|\bcomplete\s+details\s+(?:of|from)\s+(?:the\s+)?(?:document|file)\b/i;
const upload = multer({
  dest: config.uploadDir,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!supportedExtensions.has(extname(file.originalname).toLowerCase())) {
      callback(Object.assign(new Error('Upload a TXT, Markdown, CSV, PDF, or DOCX document.'), { statusCode: 415 }));
      return;
    }
    callback(null, true);
  },
});

const normalizeDocument = (doc: any) => ({
  id: String(doc._id ?? doc.id),
  userId: String(doc.userId ?? ''),
  name: doc.name,
  size: doc.size,
  status:
    doc.status === 'ready' &&
    (doc.embeddingDimensions !== config.geminiEmbeddingDimensions || !doc.indexedAt)
      ? 'pending'
      : doc.status ?? 'processing',
  uploadedAt: doc.uploadedAt ? new Date(doc.uploadedAt).toISOString() : new Date().toISOString(),
});

function parseStoredFileSize(size: string): number {
  const match = size.trim().match(/^([\d.]+)\s*(bytes?|b|kb|kib|mb|mib|gb|gib)?$/i);
  if (!match) throw new Error('A document has an invalid stored file size.');

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('A document has an invalid stored file size.');
  }

  const unit = (match[2] ?? 'B').toLowerCase();
  const multiplier = unit.startsWith('g') ? 1024 ** 3
    : unit.startsWith('m') ? 1024 ** 2
      : unit.startsWith('k') ? 1024
        : 1;
  return amount * multiplier;
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  if (bytes >= 1024 ** 2) {
    return `${(bytes / 1024 ** 2).toFixed(bytes >= 10 * 1024 ** 2 ? 0 : 1)} MB`;
  }
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${Math.max(1, Math.round(bytes))} B`;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function extractText(filePath: string, originalName: string): Promise<string> {
  const extension = extname(originalName).toLowerCase();
  if (extension === '.pdf') {
    return (await pdfParse(await readFile(filePath))).text;
  }
  if (extension === '.docx') {
    return (await mammoth.extractRawText({ path: filePath })).value;
  }
  return readFile(filePath, 'utf8');
}

router.post('/upload', authMiddleware, upload.single('file'), async (req: AuthenticatedRequest, res) => {
  const currentUser = req.user;
  const file = req.file;

  if (!file) return res.status(400).json({ message: 'No file attached.' });

  let temporaryFilePath: string | undefined = file.path;
  let storedFilePath: string | undefined;
  let documentCreated = false;

  try {
    if (mongoose.connection.readyState !== 1) {
      throw new RagServiceError('Document uploads require a connected MongoDB Atlas database for vector indexing.', 503);
    }

    const content = (await extractText(file.path, file.originalname)).trim();
    if (!content) {
      return res.status(422).json({ message: 'No readable text was found in the document.' });
    }

    const cappedContent = content.slice(0, 100000);
    const storageName = `${randomUUID()}${extname(file.originalname).toLowerCase()}`;
    storedFilePath = join(config.uploadDir, storageName);
    await rename(file.path, storedFilePath);
    temporaryFilePath = undefined;

    const newDocument = await DocumentModel.create({
      userId: currentUser!.id,
      name: file.originalname,
      storageName,
      size: `${Math.max(1, Math.round(file.size / 1024))} KB`,
      sizeBytes: file.size,
      status: 'processing',
      content: cappedContent,
      uploadedAt: new Date(),
      embeddingDimensions: config.geminiEmbeddingDimensions,
    });
    documentCreated = true;

    try {
      await RagService.indexDocument({
        userId: currentUser!.id,
        documentId: String(newDocument._id),
        documentName: newDocument.name,
        content: cappedContent,
      });
      newDocument.status = 'ready';
      newDocument.indexedAt = new Date();
      newDocument.embeddingDimensions = config.geminiEmbeddingDimensions;
      await newDocument.save();
      return res.status(201).json(normalizeDocument(newDocument));
    } catch (error) {
      try {
        await DocumentChunkModel.deleteMany({ userId: newDocument.userId, documentId: newDocument._id });
        newDocument.status = 'failed';
        await newDocument.save();
      } catch (cleanupError) {
        console.error('Could not clean up a failed document indexing operation.', cleanupError);
        throw new RagServiceError('Document indexing failed, and its partial records could not be cleaned up.', 500);
      }
      throw error;
    }
  } finally {
    if (temporaryFilePath) {
      await unlink(temporaryFilePath).catch((error: unknown) => {
        console.error('Could not remove temporary uploaded document.', error);
      });
    }
    if (storedFilePath && !documentCreated) {
      await unlink(storedFilePath).catch((error: unknown) => {
        console.error('Could not remove uploaded document after its database record was not created.', error);
      });
    }
  }
});

router.post('/ask', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const currentUser = req.user;
  const { question } = req.body as { question?: string };
  const normalizedQuestion = question?.trim();

  if (!normalizedQuestion) return res.status(400).json({ message: 'Enter a question.' });
  if (normalizedQuestion.length > 2000) {
    return res.status(400).json({ message: 'Questions must be 2,000 characters or fewer.' });
  }

  if (!currentUser) return res.status(401).json({ message: 'Authentication required.' });
  if (mongoose.connection.readyState !== 1) {
    throw new RagServiceError('Document search requires a connected MongoDB Atlas database for vector search.', 503);
  }

  const legacyDocuments = await DocumentModel.find({
    userId: currentUser.id,
    status: 'ready',
    content: { $exists: true, $ne: '' },
    $or: [
      { indexedAt: { $exists: false } },
      { indexedAt: null },
      { embeddingDimensions: { $ne: config.geminiEmbeddingDimensions } },
    ],
  })
    .select('+content name')
    .lean();

  for (const document of legacyDocuments) {
    if (typeof document.content !== 'string' || !document.content.trim()) continue;
    await RagService.indexDocument({
      userId: currentUser.id,
      documentId: String(document._id),
      documentName: document.name,
      content: document.content,
    });
    await DocumentModel.updateOne(
      { _id: document._id, userId: currentUser.id },
      {
        $set: {
          status: 'ready',
          indexedAt: new Date(),
          embeddingDimensions: config.geminiEmbeddingDimensions,
        },
      },
    );
  }

  const hasIndexedDocuments = Boolean(await DocumentModel.exists({
    userId: currentUser.id,
    status: 'ready',
    indexedAt: { $type: 'date' },
  }));

  if (comprehensiveDocumentRequest.test(normalizedQuestion)) {
    if (!hasIndexedDocuments) {
      return res.json({ answer: 'No uploaded document is available to summarize yet.' });
    }
    const documentId = await RagService.findBestMatchingDocumentId(currentUser.id, normalizedQuestion);
    if (!documentId) {
      return res.json({ answer: 'I could not find a matching indexed document.' });
    }

    const document = await DocumentModel.findOne({
      _id: documentId,
      userId: currentUser.id,
      status: 'ready',
      indexedAt: { $type: 'date' },
    })
      .select('+content name')
      .lean();
    if (!document || typeof document.content !== 'string' || !document.content.trim()) {
      return res.json({ answer: 'I found a matching document, but its full text is unavailable. Please upload it again.' });
    }

    const answer = await answerFromDocuments(
      normalizedQuestion,
      [{ name: document.name, content: document.content }],
      { comprehensive: true },
    );
    return res.json({ answer });
  }

  const relevantChunks = hasIndexedDocuments
    ? await RagService.findRelevantChunks(currentUser.id, normalizedQuestion)
    : [];

  const answer = await answerFromDocuments(normalizedQuestion, relevantChunks);
  return res.json({ answer });
});

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const currentUser = req.user;
  if (!currentUser) return res.status(401).json({ message: 'Authentication required.' });

  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const type = typeof req.query.type === 'string' ? req.query.type : 'all';
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';
  const supportedTypes = new Set(['all', 'pdf', 'docx', 'txt', 'md', 'csv']);
  const supportedStatuses = new Set(['all', 'ready', 'pending', 'processing', 'failed']);

  if (search.length > 100) {
    return res.status(400).json({ message: 'Search must be 100 characters or fewer.' });
  }
  if (!supportedTypes.has(type)) {
    return res.status(400).json({ message: 'Choose a supported document type.' });
  }
  if (!supportedStatuses.has(status)) {
    return res.status(400).json({ message: 'Choose a valid document status.' });
  }
  if (sort !== 'newest' && sort !== 'oldest' && sort !== 'name') {
    return res.status(400).json({ message: 'Choose a valid document sort order.' });
  }

  const libraryDocuments = mongoose.connection.readyState === 1
    ? await DocumentModel.find({ userId: currentUser.id }).select('size sizeBytes').lean()
    : documents.filter((document) => document.userId === currentUser.id);
  const totalBytes = libraryDocuments.reduce((total, document) => {
    const storedSizeBytes = 'sizeBytes' in document ? document.sizeBytes : undefined;
    if (storedSizeBytes !== undefined) {
      if (!Number.isFinite(storedSizeBytes) || storedSizeBytes < 0) {
        throw new Error('A document has an invalid stored file size.');
      }
      return total + storedSizeBytes;
    }

    return total + parseStoredFileSize(document.size);
  }, 0);
  const storage = { totalBytes, totalSize: formatFileSize(totalBytes) };

  if (mongoose.connection.readyState === 1) {
    const query: Record<string, unknown> = { userId: currentUser.id };
    const nameFilters: Array<Record<string, unknown>> = [];
    if (search) nameFilters.push({ name: { $regex: escapeRegex(search), $options: 'i' } });
    if (type !== 'all') nameFilters.push({ name: { $regex: `\\.${escapeRegex(type)}$`, $options: 'i' } });
    if (nameFilters.length === 1) Object.assign(query, nameFilters[0]);
    else if (nameFilters.length > 1) query.$and = nameFilters;
    if (status === 'ready') query.status = 'ready';
    else if (status === 'processing' || status === 'failed') query.status = status;
    else if (status === 'pending') {
      query.$or = [
        { status: 'ready', indexedAt: { $exists: false } },
        { status: 'ready', embeddingDimensions: { $ne: config.geminiEmbeddingDimensions } },
      ];
    }

    const sortOrder: Record<string, 1 | -1> = sort === 'name'
      ? { name: 1 }
      : { uploadedAt: sort === 'oldest' ? 1 : -1 };
    const list = await DocumentModel.find(query).sort(sortOrder).lean();
    return res.json({ documents: list.map(normalizeDocument), ...storage });
  }

  const filteredDocuments = documents.filter((doc) => {
    if (doc.userId !== currentUser.id) return false;
    if (search && !doc.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())) return false;
    if (type !== 'all' && extname(doc.name).toLowerCase() !== `.${type}`) return false;
    if (status !== 'all' && doc.status !== status) return false;
    return true;
  });
  filteredDocuments.sort((left, right) => {
    if (sort === 'name') return left.name.localeCompare(right.name);
    const difference = new Date(left.uploadedAt).getTime() - new Date(right.uploadedAt).getTime();
    return sort === 'oldest' ? difference : -difference;
  });
  return res.json({ documents: filteredDocuments.map(normalizeDocument), ...storage });
});

router.delete('/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const currentUser = req.user;

  if (mongoose.connection.readyState === 1) {
    const existing = await DocumentModel.findOne({ _id: req.params.id, userId: currentUser!.id }).select('_id storageName');
    if (!existing) return res.status(404).json({ message: 'Document not found.' });
    await DocumentChunkModel.deleteMany({ documentId: existing._id, userId: currentUser!.id });
    const removed = await DocumentModel.findOneAndDelete({ _id: req.params.id, userId: currentUser!.id });
    if (!removed) return res.status(404).json({ message: 'Document not found.' });
    if (existing.storageName) {
      if (basename(existing.storageName) !== existing.storageName) {
        console.error('Could not remove uploaded document because its stored filename is invalid.');
      } else {
        await unlink(join(config.uploadDir, existing.storageName)).catch((error: unknown) => {
          console.error('Could not remove uploaded document from storage.', error);
        });
      }
    }
    return res.json({ message: 'Document deleted', document: normalizeDocument(removed) });
  }

  const docIndex = documents.findIndex((doc) => doc.id === req.params.id && doc.userId === currentUser?.id);
  if (docIndex === -1) return res.status(404).json({ message: 'Document not found.' });

  const [removed] = documents.splice(docIndex, 1);
  return res.json({ message: 'Document deleted', document: normalizeDocument(removed) });
});

export default router;