import { recognizeText } from '../utils/tesseractWorker.js'

export const analyzeScreenshot = async (imageInput) => {
  if (!imageInput) {
    throw new Error('Image input is required')
  }

  const extractedText = await recognizeText(imageInput)

  return {
    extractedText,
  }
}
