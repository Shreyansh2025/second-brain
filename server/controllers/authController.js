import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import User from '../models/User.js'

const generateToken = (userId) => {
  return jwt.sign(
    { id: userId },
    process.env.JWT_SECRET,
    { expiresIn: '30d' }
  )
}

// REGISTER
export const register = async (req, res) => {
  try {
    if (process.env.ALLOW_SIGNUP !== 'true') {
      return res.status(403).json({
        success: false,
        message: 'Public registration is disabled. Owner login only.',
      })
    }

    const { name, email, password } = req.body

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Name, email and password are required'
      })
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters'
      })
    }

    const existingUser = await User.findOne({ email })
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'Email already registered'
      })
    }

    const salt = await bcrypt.genSalt(10)
    const passwordHash = await bcrypt.hash(password, salt)

    const user = await User.create({ name, email, passwordHash })

    res.status(201).json({
      success: true,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email,
        telegramId: user.telegramId ?? null,
        token: generateToken(user._id),
      }
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// LOGIN
export const login = async (req, res) => {
  try {
    const { email, password } = req.body

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required'
      })
    }

    const user = await User.findOne({ email })
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password'
      })
    }

    const isMatch = await user.matchPassword(password)
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password'
      })
    }

    res.status(200).json({
      success: true,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email,
        telegramId: user.telegramId ?? null,
        token: generateToken(user._id),
      }
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// GET ME
export const getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-passwordHash')
    res.status(200).json({ success: true, data: user })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// GENERATE ONE-TIME TELEGRAM LINK CODE
export const generateTelegramLinkCode = async (req, res) => {
  try {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase()
    const codeHash = crypto.createHash('sha256').update(code).digest('hex')
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000)

    await User.findByIdAndUpdate(req.user._id, {
      $set: {
        telegramLinkCodeHash: codeHash,
        telegramLinkCodeExpiresAt: expiresAt,
      },
    })

    res.status(200).json({
      success: true,
      data: { code, expiresAt },
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// DISCONNECT TELEGRAM ACCOUNT
export const disconnectTelegram = async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user._id, {
      $unset: {
        telegramId: 1,
        telegramLinkCodeHash: 1,
        telegramLinkCodeExpiresAt: 1,
      },
    })

    res.status(200).json({
      success: true,
      message: 'Telegram account disconnected',
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}