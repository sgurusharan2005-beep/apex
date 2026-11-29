# APEX – 1v1 Sports Partner Matching PWA

Find a 1v1 sports opponent by Sport, Skill, Place, and Time.

## Features
- **3x2 Sports Grid**: Badminton, Tennis, Pickleball, Cricket, Table Tennis, Snooker.
- **Neo-Brutalist Light Theme**: Crisp high-contrast palette (`#F3F6F1`, `#111512`, `#5BC87A`).
- **Demo OTP Authentication**: Instant one-time password verification (`123456`) with automatic E.164 normalization.
- **Mandatory 100% Profile Setup**: 4-step wizard (Name, Age, Experience, Photo) with animated completion progress ring.
- **Real-Time 1v1 Chat**: Participant-isolated messaging with timestamps, HTML sanitization, and spam throttling.
- **Automated Elo Progression**: Skill-based rating updates with equal and opposite deltas upon match result confirmation.
- **Safety & Trust**: In-app user blocking, categorized reporting, unmatching, and safety reminder banner.
- **PWA & Offline Resilience**: App shell caching with service worker and offline fallback view.

## Quick Start
```bash
# Navigate to the PWA directory
cd apex-pwa

# Start the local server
node server.js
```
Open [http://localhost:8080](http://localhost:8080) in your browser.

## Running Tests
```bash
# Run full automated regression suite (Groups A through Z)
node apex-pwa/run-all-tests.js
```
