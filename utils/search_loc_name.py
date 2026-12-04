
import json
import re
from collections import defaultdict
import jionlp as jio
def search_district_fuzzy(keyword,client):
    try:
        
        
        # 选择数据库和集合
        db = client['district_db']
        collection = db['pcas']
        
        # 使用正则表达式进行模糊搜索
        query = {"name": {"$regex": keyword, "$options": "i"}}  # i选项表示不区分大小写
        results = list(collection.find(query))

        if not results:
            print(f"\n未找到名称包含 '{keyword}' 的地区")
        else:
            # print(f"\n找到 {len(results)} 条包含 '{keyword}' 的记录：")
            return results
    except Exception as e:
        print(f"发生错误: {str(e)}")
    finally:
        pass

if __name__ == "__main__":
    while True:
        keyword = input("\n请输入要搜索的地名（输入q退出）: ")
        if keyword.lower() == 'q':
            break
        search_district_fuzzy(keyword) 