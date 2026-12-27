class AppError(Exception):
    """화면에 그대로 보여 줄 수 있는 오류. 메시지는 쉬운 한국어로 쓴다."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status  # 스포티파이가 돌려준 오류 번호
