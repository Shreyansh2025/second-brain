import Tesseract from 'tesseract.js'

let workerPromise = null
let recognizeQueue = Promise.resolve()

export const getWorker = () => {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker('eng').catch((err) => {
      workerPromise = null
      throw err
    })
  }
  return workerPromise
}

export const recognizeText = (image) => {
  const task = recognizeQueue.then(async () => {
    const worker = await getWorker()
    const { data: { text } } = await worker.recognize(image)
    return text.trim()
  })

  recognizeQueue = task.catch(() => {})
  return task
}
