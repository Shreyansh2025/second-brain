import mongoose from 'mongoose'

const topicSectionSchema = new mongoose.Schema(
  {
    heading: {
      type: String,
      required: true,
      trim: true,
    },
    body: {
      type: String,
      required: true,
      trim: true,
    },
    citationResourceIds: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Resource',
        },
      ],
      default: [],
    },
  },
  { _id: false }
)

const topicCitationSchema = new mongoose.Schema(
  {
    index: {
      type: Number,
      required: true,
    },
    resourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Resource',
      required: true,
    },
    title: {
      type: String,
      default: '',
      trim: true,
    },
    type: {
      type: String,
      default: 'note',
    },
    platform: {
      type: String,
      default: '',
    },
    channel: {
      type: String,
      default: '',
    },
    siteName: {
      type: String,
      default: '',
    },
  },
  { _id: false }
)

const topicNoteSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    slug: {
      type: String,
      required: true,
      trim: true,
    },
    parentTopic: {
      type: String,
      default: 'General Knowledge',
      trim: true,
    },
    hierarchyPath: {
      type: [String],
      default: [],
    },
    overview: {
      type: String,
      default: '',
      trim: true,
    },
    livingNote: {
      type: String,
      default: '',
    },
    sections: {
      type: [topicSectionSchema],
      default: [],
    },
    citations: {
      type: [topicCitationSchema],
      default: [],
    },
    keyEntities: {
      type: [String],
      default: [],
    },
    resourceIds: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Resource',
        },
      ],
      default: [],
    },
    resourceCount: {
      type: Number,
      default: 0,
    },
    centroidEmbedding: {
      type: [Number],
      default: [],
      select: false,
    },
    embeddingModel: {
      type: String,
      default: '',
    },
    synthesisStatus: {
      type: String,
      enum: ['idle', 'pending', 'ready', 'failed'],
      default: 'idle',
    },
    lastEvaluatorDecision: {
      type: String,
      enum: ['initial', 'merged', 'skipped_redundant', 'fallback'],
      default: 'initial',
    },
    lastEvaluatorReasoning: {
      type: String,
      default: '',
    },
    lastSynthesizedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
)

topicNoteSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.centroidEmbedding
    return ret
  },
})

topicNoteSchema.index({ userId: 1, slug: 1 }, { unique: true })
topicNoteSchema.index({ userId: 1, parentTopic: 1, resourceCount: -1 })
topicNoteSchema.index({ userId: 1, updatedAt: -1 })

const TopicNote = mongoose.model('TopicNote', topicNoteSchema)

export default TopicNote
