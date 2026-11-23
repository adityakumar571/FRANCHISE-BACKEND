import express from 'express';
import {
  registerFranchise,
  createRegistration,
  getRegistrations,
  getRegistrationById,
  updateRegistration,
  deleteRegistration,
} from '../controllers/onboardingController.js';
import { verifyMainJWT } from '../middleware/authTypeMiddlewareMain.js';

const router = express.Router();

// ── PUBLIC — full franchise registration from website (no auth)
router.post('/register-franchise', registerFranchise);

// ── PUBLIC — demo request / lead capture
router.post('/registrations', createRegistration);

// ── PROTECTED — FRANCHISE-TENANT-ADMIN leads panel
router.get('/registrations',          verifyMainJWT, getRegistrations);
router.get('/registrations/:id',      verifyMainJWT, getRegistrationById);
router.patch('/registrations/:id',    verifyMainJWT, updateRegistration);
router.delete('/registrations/:id',   verifyMainJWT, deleteRegistration);

export default router;
