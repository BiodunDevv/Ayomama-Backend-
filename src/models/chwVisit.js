import mongoose from 'mongoose';

const chwVisitSchema = new mongoose.Schema({
    chwId: {type: mongoose.Schema.Types.ObjectId, ref: 'HealthWorkerProfile', required: true, index: true},
    patientId: {type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true},
    visitDate: {type: Date, required: true},
    antinentalVisitDate: {type: Date, required: false},
    contact: {type: String, default: ''},
    notes: {type: String, default: ''},
    status: {type: String, enum: ['planned', 'completed', 'cancelled'], default: 'completed'},
    visitType: {type: String, enum: ['anc', 'postnatal', 'emergency', 'other'], default: 'anc'},
    completedAt: {type: Date, default: null},
    cancelledAt: {type: Date, default: null},
    cancelReason: {type: String, default: ''},
    deletedAt: {type: Date, default: null},
    deletedBy: {type: mongoose.Schema.Types.ObjectId, ref: 'Account', default: null},
},
{timestamps: true});

chwVisitSchema.index({chwId: 1, visitDate: -1});

export default mongoose.model('CHWVisit', chwVisitSchema);
