# VoicePilot Server

## Project Name

VoicePilot Server

## Project Description

Backend API for the VoicePilot voice AI platform. It provides authentication, voice-agent management, Gemini live voice sessions, conversation history, document uploads, and knowledge-base retrieval.

## Version

- Version: `1.0.0`

## Tech Stack

- Node.js
- TypeScript
- Express.js
- MongoDB and Mongoose
- Google Gemini
- LangChain
- WebSocket
- Multer

## Dependencies

### Runtime Dependencies

- `@langchain/core`
- `@langchain/google`
- `cors`
- `dotenv`
- `express`
- `jsonwebtoken`
- `mammoth`
- `mongoose`
- `morgan`
- `multer`
- `pdf-parse`
- `ws`

### Development Dependencies

- `@types/cors`
- `@types/express`
- `@types/jsonwebtoken`
- `@types/morgan`
- `@types/multer`
- `@types/node`
- `@types/pdf-parse`
- `@types/ws`
- `nodemon`
- `ts-node`
- `typescript`

## Requirements

- Node.js `20.19+` or `22.12+`
- npm
- MongoDB
- Google Gemini API key

## Installation

```powershell
cd server
npm install
```

## Run Project

```powershell
cd server
npm run dev
```

The development command builds the project and starts `dist/app.js`.

## Build Project

```powershell
cd server
npm run build
```

The compiled files are generated in the `server/dist` directory.

## Start Built Project

```powershell
cd server
npm start
```

## Deploy on Render

Set the service root directory to `server`, then use these commands:

- **Build Command:** `npm ci --include=dev && npm run build`
- **Start Command:** `npm start`

The build requires development dependencies, including TypeScript and `@types/node`. Keep them in `devDependencies`; `npm ci --include=dev` ensures Render installs them even when `NODE_ENV=production`.
