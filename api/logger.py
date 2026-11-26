import logging

from api.request_id import get_request_id

logger = logging.getLogger("taoapp-api")
logger.setLevel(logging.INFO)
logger.propagate = False


class RequestIDFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = get_request_id() or "-"
        return True


def _attach_request_id_filter(handler: logging.Handler) -> None:
    if not any(isinstance(f, RequestIDFilter) for f in handler.filters):
        handler.addFilter(RequestIDFilter())


if not logger.hasHandlers():
    handler = logging.StreamHandler()
    formatter = logging.Formatter(
        "%(asctime)s - %(name)s - %(levelname)s - %(module)s - %(request_id)s - %(message)s"
    )
    handler.setFormatter(formatter)
    logger.addHandler(handler)

for _handler in logger.handlers:
    _attach_request_id_filter(_handler)
