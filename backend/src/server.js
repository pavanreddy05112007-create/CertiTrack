// ============================================
// CertiTrack - Express Server Entry Point
// ============================================
require("dotenv").config()

const express = require("express")
const cors = require("cors")
const helmet = require("helmet")
const morgan = require("morgan")
const cookieParser = require("cookie-parser")
const rateLimit = require("express-rate-limit")
const connectDB = require("./config/db")
const { errorHandler } = require("./middleware/errorHandler")

// Route imports
const authRoutes = require("./routes/authRoutes")
const userRoutes = require("./routes/userRoutes")
const certificateRoutes = require("./routes/certificateRoutes")
const notificationRoutes = require("./routes/notificationRoutes")
const dashboardRoutes = require("./routes/dashboardRoutes")
const departmentRoutes = require("./routes/departmentRoutes")
const courseRoutes = require("./routes/courseRoutes")
const sectionRoutes = require("./routes/sectionRoutes")

const app = express()

// Connect to MongoDB
connectDB()

// Security middleware
app.use(helmet())
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:5173",
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
)

// Rate limiting
const limiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 100,
  message: {
    success: false,
    message: "Too many requests, please try again later",
  },
})
app.use("/api/", limiter)

// Auth-specific stricter rate limit
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, message: "Too many auth attempts" },
})
app.use("/api/auth/login", authLimiter)
app.use("/api/auth/register", authLimiter)

// Body parser
app.use(express.json({ limit: "10mb" }))
app.use(express.urlencoded({ extended: true }))
app.use(cookieParser())

// Logging
if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"))
}

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "CertiTrack API is running",
    timestamp: new Date().toISOString(),
  })
})

// API Routes
app.use("/api/auth", authRoutes)
app.use("/api/users", userRoutes)
app.use("/api/certificates", certificateRoutes)
app.use("/api/notifications", notificationRoutes)
app.use("/api/dashboard", dashboardRoutes)
app.use("/api/departments", departmentRoutes)
app.use("/api/courses", courseRoutes)
app.use("/api/sections", sectionRoutes)

// 404 handler
app.use("*", (req, res) => {
  res
    .status(404)
    .json({ success: false, message: `Route ${req.originalUrl} not found` })
})

// Global error handler
app.use(errorHandler)

const PORT = process.env.PORT || 5000
if (process.env.NODE_ENV !== "production" || !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(
      `🚀 CertiTrack server running on port ${PORT} in ${process.env.NODE_ENV || "development"} mode`,
    )
  })
}

module.exports = app
