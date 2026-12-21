import mongoose from 'mongoose'

// A worker-owned patient record. It is deliberately NOT linked to a mother Account
// by phone number; linking happens only through the mother-approved care-team grant.
const patientSchema = new mongoose.Schema({
    name: {type: String, required: true, trim: true},
    pregnancyStage: {type: String, required: false, default: ""},
    patientVisitDate: {type: Date, required: false},
    antinentalVisitDate: {type: Date, required: false},
    contact: {type: String, required: true, trim: true},
    healthLogs: [{type: mongoose.Schema.Types.ObjectId, ref: 'HealthLog'}],
    visits: [{type: mongoose.Schema.Types.ObjectId, ref: 'CHWVisit'}],
    linkedHealthWorker: { type: mongoose.Schema.Types.ObjectId, ref: 'HealthWorkerProfile', required: true, index: true },
    // set only after the mother approves a care grant; never inferred from a phone number
    careGrant: {type: mongoose.Schema.Types.ObjectId, ref: 'CareGrant', default: null},
    deletedAt: {type: Date, default: null},
    deletedBy: {type: mongoose.Schema.Types.ObjectId, ref: 'Account', default: null},
    deleteReason: {type: String, default: ''},
},{timestamps: true})

patientSchema.index({ linkedHealthWorker: 1, contact: 1 });

export default mongoose.model('Patient', patientSchema);
