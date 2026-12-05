import mongoose from 'mongoose'
import TopicNote from '../models/TopicNote.js'
import Resource from '../models/Resource.js'
import { emitToUser } from '../utils/socket.js'
import {
  buildTopicTreeGroups,
  enqueueTopicSynthesisById,
  maybeTriggerTopicBackfill,
  rebuildUserTopicTree,
} from '../services/conceptSynthesizer.js'

const computeTopicGraphEdges = (topics = []) => {
  const edges = []
  for (let i = 0; i < topics.length; i += 1) {
    const a = topics[i]
    const resSetA = new Set((a.resourceIds || []).map((id) => String(id)))
    const entSetA = new Set((a.keyEntities || []).map((e) => e.toLowerCase()))

    for (let j = i + 1; j < topics.length; j += 1) {
      const b = topics[j]
      let sharedResources = 0
      for (const id of b.resourceIds || []) {
        if (resSetA.has(String(id))) sharedResources += 1
      }

      let sharedEntities = 0
      for (const ent of b.keyEntities || []) {
        if (entSetA.has(ent.toLowerCase())) sharedEntities += 1
      }

      const sameParent = a.parentTopic && a.parentTopic === b.parentTopic ? 1 : 0
      const weight = sharedResources * 3 + sharedEntities * 2 + sameParent

      if (sharedResources > 0 || sharedEntities > 0) {
        edges.push({
          fromTopicId: String(a._id),
          toTopicId: String(b._id),
          sharedResources,
          sharedEntities,
          weight,
        })
      }
    }
  }

  edges.sort((x, y) => y.weight - x.weight)
  return edges.slice(0, 30)
}

// GET /api/topics
export const getTopics = async (req, res) => {
  try {
    maybeTriggerTopicBackfill(req.user._id)

    const topics = await TopicNote.find({ userId: req.user._id }).sort({
      resourceCount: -1,
      updatedAt: -1,
    })

    const groups = buildTopicTreeGroups(topics)
    const uniqueResourceIds = new Set()
    for (const t of topics) {
      for (const rid of t.resourceIds || []) {
        uniqueResourceIds.add(String(rid))
      }
    }

    const graphEdges = computeTopicGraphEdges(topics)

    res.status(200).json({
      success: true,
      data: topics,
      meta: {
        totalTopics: topics.length,
        clusteredResourceCount: uniqueResourceIds.size,
        groups,
        graphEdges,
      },
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to load topics',
    })
  }
}

// GET /api/topics/:id (supports ObjectId or slug)
export const getTopicById = async (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim()
    const lookup = mongoose.Types.ObjectId.isValid(rawId)
      ? { _id: rawId, userId: req.user._id }
      : { slug: rawId.toLowerCase(), userId: req.user._id }

    const topic = await TopicNote.findOne(lookup)
    if (!topic) {
      return res.status(404).json({
        success: false,
        message: 'Topic not found',
      })
    }

    const resourceDocs = await Resource.find({
      _id: { $in: topic.resourceIds || [] },
      userId: req.user._id,
    })

    const docMap = new Map(resourceDocs.map((d) => [String(d._id), d]))
    const orderedSources = []

    if (Array.isArray(topic.citations) && topic.citations.length > 0) {
      for (const cit of topic.citations) {
        const doc = docMap.get(String(cit.resourceId))
        if (doc) {
          orderedSources.push({
            index: cit.index,
            resource: doc,
          })
          docMap.delete(String(cit.resourceId))
        }
      }
    }

    // Append any newly linked resource not yet listed in citations
    let nextIdx = orderedSources.length + 1
    for (const rid of topic.resourceIds || []) {
      const doc = docMap.get(String(rid))
      if (doc) {
        orderedSources.push({
          index: nextIdx,
          resource: doc,
        })
        nextIdx += 1
        docMap.delete(String(rid))
      }
    }

    res.status(200).json({
      success: true,
      data: {
        ...topic.toJSON(),
        sources: orderedSources,
      },
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid topic ID' : 'Failed to fetch topic',
    })
  }
}

// POST /api/topics/:id/synthesize
export const triggerTopicSynthesis = async (req, res) => {
  try {
    const updated = await TopicNote.findOneAndUpdate(
      {
        _id: req.params.id,
        userId: req.user._id,
      },
      { $set: { synthesisStatus: 'pending' } },
      { returnDocument: 'after' }
    )

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Topic not found',
      })
    }

    emitToUser(updated.userId, 'topic:updated', updated)
    enqueueTopicSynthesisById(updated._id, { force: true })

    res.status(202).json({
      success: true,
      data: updated,
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid topic ID' : 'Failed to start topic synthesis',
    })
  }
}

// POST /api/topics/rebuild
export const rebuildTopics = async (req, res) => {
  try {
    const force = Boolean(req.body?.force)
    const limit = Math.max(1, Math.min(150, Number(req.body?.limit) || 60))
    const result = await rebuildUserTopicTree(req.user._id, { force, limit })

    res.status(202).json({
      success: true,
      data: result,
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to rebuild Topic Tree',
    })
  }
}
