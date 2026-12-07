// The demo's fetch bridge puts an uploaded file on req.file already, shaped like multer's.
const multer = () => ({ single: () => (req, res, next) => next(), none: () => (req, res, next) => next() });
multer.memoryStorage = () => ({});
export default multer;
