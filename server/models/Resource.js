import mongoose from "mongoose";

const resourceChunkSchema = new mongoose.Schema(
    {
        chunkIndex: {
            type: Number,
            required: true,
        },
        source: {
            type: String,
            enum: ['overview', 'summary', 'transcript', 'body', 'ocr'],
            default: 'overview',
        },
        text: {
            type: String,
            required: true,
        },
        startChar: {
            type: Number,
            default: 0,
        },
        endChar: {
            type: Number,
            default: 0,
        },
        embedding: {
            type: [Number],
            default: [],
        },
    },
    { _id: false }
);

const relatedResourceSchema = new mongoose.Schema(
    {
        resourceId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Resource",
            required: true,
        },
        similarity: {
            type: Number,
            required: true,
        },
    },
    { _id: false }
);

const resourceSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        type:{
            type: String,
            enum: ['link','video', 'note', 'other'],
            required: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
        },
        description: {
            type: String,
            trim: true,
        },
        tags: {
            type: [String],
            default: [],
        },
        isFavorite: {
            type: Boolean,
            default: false, 
        },

        // link specific
        url: String,
        siteName: String,
        previewImage: String,

        //video specific
        platform: {
            type: String,
        },
        videoId: String,
        channel: String,
        duration: String,
        thumbnail: String,

        // image/reel specific
        imageUrl: String,
        extractedText: String,
        youtubeVideoId: String,
        youtubeTitle: String,

        //note specific
        body: String,

        //custom type
        customType: String,

        // AI content ingestion & synthesis (Phase 1)
        summary: {
            type: [String],
            default: [],
        },
        transcript: {
            type: String,
            default: '',
        },
        keyEntities: {
            type: [String],
            default: [],
        },
        ingestionStatus: {
            type: String,
            enum: ['pending', 'ready', 'failed'],
            default: 'ready',
        },

        // Semantic chunking, vector embeddings & Connected Ideas (Phase 2)
        chunks: {
            type: [resourceChunkSchema],
            default: [],
            select: false,
        },
        embedding: {
            type: [Number],
            default: [],
            select: false,
        },
        chunkCount: {
            type: Number,
            default: 0,
        },
        embeddingModel: {
            type: String,
            default: '',
        },
        embeddingStatus: {
            type: String,
            enum: ['idle', 'pending', 'ready', 'failed'],
            default: 'idle',
        },
        indexedAt: {
            type: Date,
            default: null,
        },
        relatedResources: {
            type: [relatedResourceSchema],
            default: [],
        },

        // Topic Tree & Living Concept Notes (Phase 3)
        topicIds: {
            type: [
                {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: "TopicNote",
                },
            ],
            default: [],
        },
        primaryTopic: {
            type: String,
            default: '',
            trim: true,
        },
    },
    { timestamps: true }
)

// Strip heavy float vectors whenever serialized to JSON (HTTP responses & Socket.IO)
resourceSchema.set("toJSON", {
    transform(_doc, ret) {
        delete ret.chunks;
        delete ret.embedding;
        return ret;
    },
});

resourceSchema.index({ userId: 1, createdAt: -1 })
resourceSchema.index({ userId: 1, tags: 1 })
resourceSchema.index({ userId: 1, embeddingStatus: 1 })

const Resource = mongoose.model("Resource", resourceSchema);

export default Resource;
