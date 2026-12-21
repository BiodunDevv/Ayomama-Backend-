import mongoose from 'mongoose';

// Vitals are optional: a worker may record a risk observation without a full set of
// measurements. Missing values are stored as null, never as invented numbers.
const healthLogSchema = new mongoose.Schema({
    patientId: {type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true},
    authorWorkerId: {type: mongoose.Schema.Types.ObjectId, ref: 'HealthWorkerProfile', required: true, index: true},
    pregnancyStage: {type: String, default: ''},
    visitDate: {type: Date, required: true},
    medicationInfo: {
        medicationName: {type: String, required: false},
        dosage: {type: String, required: false},
        frequency: {type: String, required: false},
        route: {type: String, required: false},
        status: {type: String, enum: ["active", "completed", "discontinued"], required: false},
        startDate: {type: Date, required: false},
        endDate: {type: Date, required: false},
        Notes: {type: String, required: false},
    },
    riskStatus: {type: String, enum: ["safe","monitor","urgent"], required: true},
    medicalHistory: {type: String, default: ''},
    patientInformation: {
        temperature: {type: Number, default: null},
        weight: {type: Number, default: null},
        bloodLevel: {type: Number, default: null},
        bloodPressure: {type: String, default: ''},
    },
    ward: {type: String, required: false},
    // every correction keeps the values it replaced
    revisions: [{
        at: {type: Date, default: Date.now},
        by: {type: mongoose.Schema.Types.ObjectId, ref: 'Account'},
        previous: {type: mongoose.Schema.Types.Mixed},
    }],
    deletedAt: {type: Date, default: null},
    deletedBy: {type: mongoose.Schema.Types.ObjectId, ref: 'Account', default: null},
    deleteReason: {type: String, default: ''},
},{timestamps: true});

healthLogSchema.index({patientId: 1, visitDate: -1});

export default mongoose.model('HealthLog', healthLogSchema)
